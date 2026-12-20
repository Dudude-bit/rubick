//! Shared exec-credential types used by both the exec flow and the
//! native-cloud fallback that fakes one.

use kube::config::ExecAuthCluster;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

#[derive(Deserialize)]
pub(super) struct ExecCredential {
    pub status: Option<ExecCredentialStatus>,
}

#[derive(Deserialize)]
pub(super) struct ExecCredentialStatus {
    #[serde(rename = "expirationTimestamp")]
    pub expiration_timestamp: Option<String>,
    pub token: Option<String>,
    #[serde(rename = "clientCertificateData")]
    pub client_certificate_data: Option<String>,
    #[serde(rename = "clientKeyData")]
    pub client_key_data: Option<String>,
}

#[derive(Debug, Serialize)]
pub(super) struct ExecCredentialSpec {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub interactive: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cluster: Option<ExecAuthCluster>,
}

#[derive(Debug, Serialize)]
pub(super) struct ExecCredentialRequest {
    pub kind: Option<String>,
    #[serde(rename = "apiVersion")]
    pub api_version: Option<String>,
    pub spec: Option<ExecCredentialSpec>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status: Option<serde_json::Value>,
}

/// Parameters for creating a terminal session for exec auth
pub(super) struct ExecTerminalParams {
    pub command: String,
    pub args: Vec<String>,
    pub env: HashMap<String, String>,
}

/// What a bearer token turned out to be once the console had finished
/// drawing it. Four states, because the alternative is one bare 401 for all
/// of them, and only some are the reader's to fix.
#[derive(Debug, PartialEq, Eq)]
pub(super) enum TokenShape {
    Intact,
    /// Whitespace removed; the count is what the log reports.
    Mended {
        removed: usize,
    },
    /// Holds a byte an HTTP header cannot carry, so it can only be damage.
    Unusable {
        first_bad: char,
    },
    /// Whitespace was all there was.
    Empty,
}

/// Repair what a console put inside a bearer token, and say what was found.
///
/// `unwrap_console_breaks` takes out the control bytes, but not a space —
/// ordinary data inside a JSON string, damage inside an `id_token`, which the
/// cluster answers with a bare `Unauthorized`. The line between damage and
/// data is what the transport can carry: `http` accepts every byte
/// `0x20..=0x7E`, so a Rancher token's `:` travels and must keep travelling.
/// Only bytes no header can hold are called damage here.
pub(super) fn mend_bearer_token(token: &mut String) -> TokenShape {
    let before = token.len();
    token.retain(|c| !c.is_whitespace());
    let removed = before - token.len();

    if let Some(bad) = token.chars().find(|c| !c.is_ascii_graphic()) {
        return TokenShape::Unusable { first_bad: bad };
    }
    if token.is_empty() {
        return TokenShape::Empty;
    }
    if removed > 0 {
        return TokenShape::Mended { removed };
    }
    TokenShape::Intact
}

/// What a token that claims to be a JWT turned out to say.
///
/// The three states exist because they are three different things to do, and
/// the cluster answers all of them with the same bare `Unauthorized`.
#[derive(Debug, PartialEq, Eq)]
pub(super) enum TokenReading {
    /// Not a JWT. Rancher issues `<id>:<secret>`, and a bare opaque string is
    /// a credential too — nothing here is entitled to judge either.
    Opaque,
    /// A JWT that reads, and the deadline it names where it names one.
    Jwt {
        expires_at: Option<chrono::DateTime<chrono::Utc>>,
    },
    /// A JWT header, and then a payload that is not one. A token cannot be
    /// half a JWT: whatever produced this damaged it in transit.
    Damaged { why: String },
}

fn decode_segment(segment: &str) -> Option<Vec<u8>> {
    use base64::Engine;
    base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(segment)
        .ok()
}

/// Read a bearer token as a JWT, where it is one.
///
/// The header decides: once a `alg` object has been seen, a payload that will
/// not decode is damage rather than a token this cannot judge. A console that
/// drew the token twice leaves exactly that, and it is as whitespace-free as
/// the real thing, so [`mend_bearer_token`] finds nothing to mend.
pub(super) fn read_jwt(token: &str) -> TokenReading {
    let claims = match jwt_claims(token) {
        Ok(claims) => claims,
        Err(reading) => return reading,
    };
    TokenReading::Jwt {
        expires_at: claims
            .get("exp")
            .and_then(serde_json::Value::as_i64)
            .and_then(|secs| chrono::DateTime::from_timestamp(secs, 0)),
    }
}

pub(super) fn jwt_claims(token: &str) -> Result<serde_json::Value, TokenReading> {
    let mut parts = token.split('.');
    let (Some(header), Some(payload), Some(_signature), None) =
        (parts.next(), parts.next(), parts.next(), parts.next())
    else {
        return Err(TokenReading::Opaque);
    };

    let Some(header_json) = decode_segment(header)
        .and_then(|bytes| serde_json::from_slice::<serde_json::Value>(&bytes).ok())
    else {
        return Err(TokenReading::Opaque);
    };
    if header_json.get("alg").is_none() {
        return Err(TokenReading::Opaque);
    }

    let Some(bytes) = decode_segment(payload) else {
        return Err(TokenReading::Damaged {
            why: "its payload is not the base64url a JWT carries".to_string(),
        });
    };
    serde_json::from_slice(&bytes).map_err(|_| TokenReading::Damaged {
        why: "its payload decodes to something that is not the JSON of a claim set".to_string(),
    })
}

/// Extract an `ExecCredential` JSON object from a (possibly noisy)
/// stdout buffer.
///
/// The length of a run that is long enough to be a credential rather than a
/// word. A `kubectl` subcommand or an error's prose never reaches it; the
/// shortest thing here that does is a base64 client key.
const CREDENTIAL_RUN: usize = 32;

/// Replace anything credential-shaped with a count of what was there.
///
/// **Every text that can carry a credential goes through here**, because one
/// string reaches two places with different rules: the pane, where whoever
/// reads it owns the token anyway, and `rubick.log`, which outlives the run
/// and which Diagnostics invites the reader to send to a maintainer. What is
/// wanted from a preview is the shape — which field, how long, what came
/// before the JSON — and never the bytes.
#[must_use]
pub(crate) fn without_credentials(text: &str) -> String {
    use std::fmt::Write as _;

    fn flush(run: &mut String, out: &mut String) {
        let len = run.chars().count();
        if len >= CREDENTIAL_RUN {
            let _ = write!(out, "<{len} characters>");
        } else {
            out.push_str(run);
        }
        run.clear();
    }

    let mut out = String::with_capacity(text.len());
    let mut run = String::new();
    for ch in text.chars() {
        if ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_' | '.' | '+' | '/' | '=') {
            run.push(ch);
        } else {
            flush(&mut run, &mut out);
            out.push(ch);
        }
    }
    flush(&mut run, &mut out);
    out
}

/// The child runs under a real PTY, so prompts, status lines and ANSI
/// sequences are tee'd into the buffer ahead of the final JSON, and a raw
/// `from_slice` fails because the bytes do not start with `{`. So scan every
/// `{`, and newest-first (the `ExecCredential` is the last structured output)
/// consume one balanced object there — the first that parses *and* has a
/// `kind`/`status` wins. On total failure, return the earliest candidate's
/// error, to stay close to what `from_slice(&buffer)` said on clean input.
pub(super) fn extract_exec_credential(buffer: &[u8]) -> Result<ExecCredential, String> {
    let starts: Vec<usize> = buffer
        .iter()
        .enumerate()
        .filter_map(|(i, &b)| if b == b'{' { Some(i) } else { None })
        .collect();

    if starts.is_empty() {
        return Err(format!(
            "no JSON object found in {} bytes of stdout",
            buffer.len()
        ));
    }

    let mut last_parse_err: Option<String> = None;
    let mut fallback_no_status: Option<ExecCredential> = None;

    // Walk candidates newest-first. ExecCredential is the final
    // structured output, so a later `{` is more likely to be the
    // real one. The `has_status` filter is what keeps us from
    // mistaking a nested `{"token": "..."}` (inside the outer
    // `"status": { ... }`) for the credential itself — that nested
    // fragment also parses successfully into `ExecCredential` since
    // every field is `Option`, but its `.status` is `None`.
    for &start in starts.iter().rev() {
        let end = match find_balanced_object_end(&buffer[start..]) {
            Some(rel_end) => start + rel_end,
            None => continue,
        };

        let candidate = unwrap_console_breaks(&buffer[start..=end]);
        match serde_json::from_slice::<ExecCredential>(&candidate) {
            Ok(cred) if cred.status.is_some() => return Ok(cred),
            Ok(cred) => {
                // Parses, but no `status` — keep as fallback so the
                // downstream "missing status" error message stays
                // accurate when nothing better turns up.
                fallback_no_status.get_or_insert(cred);
            }
            // A serde type error may quote the offending credential.
            Err(_) => last_parse_err = Some("invalid credential JSON".into()),
        }
    }

    if let Some(cred) = fallback_no_status {
        return Ok(cred);
    }
    Err(last_parse_err.unwrap_or_else(|| "no parseable JSON object in stdout".to_string()))
}

/// Drop what a console put inside a JSON string, and nothing else.
///
/// `ConPTY` hands back the rendered screen, so a hard line break at the
/// 80-column width lands inside the quoted `id_token`, and a raw control byte
/// inside a JSON string is not JSON. Removing one is exact, not heuristic: it
/// is never valid there, so it cannot change a document that already parsed —
/// only rescue one a console broke. ANSI `ESC [ ... m` goes for the same
/// reason. Whitespace outside a string is legal and is left as it was.
fn unwrap_console_breaks(slice: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(slice.len());
    let mut in_string = false;
    let mut escaped = false;
    let mut i = 0;

    while i < slice.len() {
        let b = slice[i];

        if in_string && b == 0x1b {
            // ESC: skip the whole sequence rather than the escape alone,
            // or its parameter bytes would land in the token.
            i += 1;
            if i < slice.len() && slice[i] == b'[' {
                i += 1;
                while i < slice.len() && !(0x40..=0x7e).contains(&slice[i]) {
                    i += 1;
                }
            }
            i += 1;
            continue;
        }

        if in_string && b < 0x20 && !escaped {
            i += 1;
            continue;
        }

        out.push(b);

        if escaped {
            escaped = false;
        } else if in_string && b == b'\\' {
            escaped = true;
        } else if b == b'"' {
            in_string = !in_string;
        }

        i += 1;
    }

    out
}

/// Find the offset of the matching closing brace for the `{` at
/// position 0 of `slice`. Returns `None` if the braces don't balance
/// before EOF. Respects JSON string literals so `}` inside a string
/// doesn't close the object.
fn find_balanced_object_end(slice: &[u8]) -> Option<usize> {
    debug_assert_eq!(slice.first().copied(), Some(b'{'));
    let mut frame = ObjectFrame::default();
    slice.iter().position(|&byte| {
        frame.push(byte);
        frame.depth == 0
    })
}

#[derive(Default)]
struct ObjectFrame {
    depth: usize,
    quoted: bool,
    escaped: bool,
}

impl ObjectFrame {
    fn push(&mut self, byte: u8) {
        if self.quoted {
            if self.escaped {
                self.escaped = false;
            } else if byte == b'\\' {
                self.escaped = true;
            } else if byte == b'"' {
                self.quoted = false;
            }
        } else {
            match byte {
                b'"' => self.quoted = true,
                b'{' => self.depth += 1,
                b'}' => self.depth -= 1,
                _ => {}
            }
        }
    }
}

/// A PTY carries prompts and the final reply together. Keep every object
/// private from its opening brace, even if the child never finishes it.
#[derive(Default)]
pub(crate) struct PromptText {
    frame: ObjectFrame,
    pending: Vec<u8>,
    damaged: bool,
}

impl PromptText {
    pub(crate) fn new_prompts(&mut self, data: &[u8]) -> Vec<u8> {
        let mut visible = Vec::new();
        if self.damaged {
            return visible;
        }
        let mut start = 0;
        for (offset, &byte) in data.iter().enumerate() {
            if self.frame.depth == 0 {
                if byte != b'{' {
                    visible.push(byte);
                    continue;
                }
                start = offset;
            }
            if offset - start >= crate::auth::MAX_EXEC_OUTPUT - self.pending.len() {
                self.damaged = true;
                return visible;
            }
            self.frame.push(byte);
            if self.frame.depth != 0 {
                continue;
            }
            let segment = &data[start..=offset];
            let object = if self.pending.is_empty() {
                segment
            } else {
                self.pending.extend_from_slice(segment);
                self.pending.as_slice()
            };
            let name = &object[1..object.len() - 1];
            if std::str::from_utf8(name).is_ok_and(|s| {
                !s.trim().is_empty()
                    && s.chars()
                        .all(|c| c.is_alphanumeric() || matches!(c, '_' | '-' | ' '))
            }) {
                visible.extend_from_slice(object);
            } else if serde_json::from_slice::<&serde_json::value::RawValue>(object).is_err() {
                // A broken prefix can invert quote state. Its apparent end
                // might be a brace inside the next credential's token.
                self.damaged = true;
                return visible;
            }
            self.pending.clear();
        }
        if self.frame.depth != 0 {
            self.pending.extend_from_slice(&data[start..]);
        }
        visible
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The ordinary case has to stay ordinary: a token that arrived whole is
    /// reported as whole and comes back byte-identical. Would break if
    /// mending rewrote a value it had no business touching.
    #[test]
    fn a_token_that_arrived_whole_is_left_alone() {
        let mut token = "eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiIxIn0.c2ln-_~+/=".to_string();
        let before = token.clone();

        assert_eq!(mend_bearer_token(&mut token), TokenShape::Intact);
        assert_eq!(token, before);
    }

    /// The reported failure, one layer below where it is felt: `ConPTY` hands
    /// back the rendered screen, and what `unwrap_console_breaks` cannot
    /// remove is the padding, because a space inside a JSON string is data.
    /// A space inside an `id_token` is not — it is a credential the API server
    /// answers `Unauthorized` without naming a cause. Would break if
    /// whitespace survived into the header.
    #[test]
    fn a_token_the_console_broke_across_rows_comes_back_in_one_piece() {
        // A row that ends short is padded out to the console width, and the
        // next one starts after a hard break: five whitespace characters per
        // row boundary.
        const BREAK: &str = "   \r\n";
        let whole = format!("{}.{}.{}", "e".repeat(40), "p".repeat(40), "s".repeat(40));
        let rows: Vec<String> = whole
            .as_bytes()
            .chunks(32)
            .map(|c| String::from_utf8_lossy(c).into_owned())
            .collect();
        let mut token = rows.join(BREAK);

        assert_eq!(
            mend_bearer_token(&mut token),
            TokenShape::Mended {
                removed: (rows.len() - 1) * BREAK.len()
            }
        );
        assert_eq!(token, whole);
    }

    /// The line is what a header can carry, not what RFC 7235 lets a client
    /// send. Rancher's exec plugin emits `<id>:<secret>` and the colon is
    /// structural; `http` accepts it and the cluster authenticates on it
    /// today. An earlier version of this function tested `token68` and
    /// refused every Rancher login on every platform. Would break if the
    /// charset narrowed again.
    #[test]
    fn a_token_carrying_punctuation_a_header_accepts_is_left_alone() {
        for whole in [
            "kubeconfig-u-abcde1234:x9f7q2mnb4vzt8k6hjw3rslp5dgy0c", // Rancher
            "sha256~aGVsbG8td29ybGQ",                                // OpenShift
            "k8s-aws-v1.aHR0cHM6Ly9zdHM",                            // aws-iam-authenticator
            "ya29.a0AfB_byC-9xK",                                    // gcloud
        ] {
            let mut token = whole.to_string();
            assert_eq!(
                mend_bearer_token(&mut token),
                TokenShape::Intact,
                "{whole} is a credential in the wild"
            );
            assert_eq!(token, whole);
        }
    }

    /// Whitespace was all of it. Storing the empty string buys the same
    /// anonymous 401 this function exists to prevent. Would break if an empty
    /// token were reported mended and sent.
    #[test]
    fn a_token_that_was_only_whitespace_is_not_a_token() {
        let mut token = " \r\n\t ".to_string();

        assert_eq!(mend_bearer_token(&mut token), TokenShape::Empty);
    }

    /// A console leaves both at once: padding, and an escape whose tail
    /// `unwrap_console_breaks` did not reach. Damage has to outrank repair,
    /// or the token is reported mended and sent, and the silent 401 is back.
    /// Would break if the whitespace check returned before the byte check.
    #[test]
    fn damage_outranks_repair_when_a_token_carries_both() {
        let mut token = "head.pay load\u{1b}]0;t\u{7}.sig".to_string();

        assert_eq!(
            mend_bearer_token(&mut token),
            TokenShape::Unusable {
                first_bad: '\u{1b}'
            }
        );
    }

    /// Whitespace removal explains a console's padding and nothing further,
    /// so a byte no header can hold stops here with the character named
    /// rather than reaching the cluster. Would break if an unusable token
    /// were reported as mended.
    #[test]
    fn a_token_holding_more_than_whitespace_is_reported_unusable() {
        let mut token = "abc.def\u{1b}[0m.ghi".to_string();

        assert_eq!(
            mend_bearer_token(&mut token),
            TokenShape::Unusable {
                first_bad: '\u{1b}'
            }
        );
    }

    /// The count in the report is the number of characters taken out, not
    /// the number of rows or bytes — it is what a reader compares against
    /// the console width to recognise their own terminal in it.
    #[test]
    fn the_report_counts_the_characters_removed() {
        let mut token = " a b ".to_string();
        assert_eq!(
            mend_bearer_token(&mut token),
            TokenShape::Mended { removed: 3 }
        );
        assert_eq!(token, "ab");
    }

    /// Reported against 4.7.3 on Windows (#106): "Exec credentials missing
    /// status" from a `kubectl oidc-login get-token` that works under
    /// `kubectl` and under Lens.
    ///
    /// The plugin runs under a PTY so it behaves interactively. On Unix a
    /// pty master hands back exactly the bytes the child wrote — wrapping is
    /// the terminal's own business at draw time. `ConPTY` is not that: it is a
    /// screen buffer, and what you read back is the rendered screen, hard
    /// line breaks and all, at whatever width the console was opened with.
    /// Ours is opened at 80 columns and an `id_token` is one to two kilobytes,
    /// so the break lands inside the quoted JWT — and a raw newline inside a
    /// JSON string is not JSON.
    ///
    /// The credential then fails to parse, the extractor falls back to some
    /// smaller balanced object that has no `status`, and the reader is told
    /// their credentials are missing a field the plugin did in fact write.
    #[test]
    fn reads_a_credential_a_console_wrapped_mid_token() {
        let token = "e".repeat(600);
        let json = format!(
            r#"{{"kind":"ExecCredential","apiVersion":"client.authentication.k8s.io/v1beta1","status":{{"token":"{token}"}}}}"#
        );
        // What a ConPTY read gives back: the same bytes with CRLF driven in
        // every 80 columns.
        let wrapped: String = json
            .as_bytes()
            .chunks(80)
            .map(|chunk| String::from_utf8_lossy(chunk).to_string())
            .collect::<Vec<_>>()
            .join("\r\n");

        let cred = extract_exec_credential(wrapped.as_bytes())
            .expect("a wrapped credential is still a credential");
        assert_eq!(
            cred.status.expect("status").token.as_deref(),
            Some(token.as_str()),
            "the token must come back whole, without the console's breaks"
        );
    }

    /// The same rescue must not become a licence to rewrite the token. A
    /// backslash-escaped `\n` is data the plugin wrote and has to survive;
    /// only a raw control byte — which is never valid inside a JSON string —
    /// may be dropped.
    #[test]
    fn keeps_the_escapes_the_plugin_actually_wrote() {
        let buf = br#"{"kind":"ExecCredential","status":{"token":"a\nb\tc"}}"#;
        let cred = extract_exec_credential(buf).expect("parses");
        assert_eq!(cred.status.unwrap().token.as_deref(), Some("a\nb\tc"));
    }

    /// A console may colour what it echoes. An escape sequence inside the
    /// quoted token is the terminal talking, not the plugin, and dropping
    /// only the ESC would leave `[0m` behind in the credential.
    #[test]
    fn drops_a_whole_escape_sequence_from_inside_a_token() {
        let buf = b"{\"kind\":\"ExecCredential\",\"status\":{\"token\":\"ab\x1b[0mcd\"}}";
        let cred = extract_exec_credential(buf).expect("parses");
        assert_eq!(cred.status.unwrap().token.as_deref(), Some("abcd"));
    }

    /// The token never reaches the file.
    ///
    /// `rubick.log` outlives the run and Diagnostics invites the reader to
    /// send it, so the plugin's stdout preview — which is the `ExecCredential`
    /// JSON — cannot carry the bearer token it failed to parse. Fails if the
    /// preview stops going through this.
    #[test]
    fn a_preview_of_a_credential_keeps_the_shape_and_drops_the_secret() {
        let token = "a".repeat(3794);
        let masked = without_credentials(&format!(
            r#"error: not logged in{{"kind":"ExecCredential","status":{{"token":"{token}"}}}}"#
        ));

        assert!(!masked.contains(&token), "the token survived: {masked}");
        assert!(
            masked.contains("<3794 characters>"),
            "the length is what a reader needs: {masked}"
        );
        // The shape is the whole point of a preview.
        assert!(masked.contains("\"kind\""), "{masked}");
        assert!(masked.contains("ExecCredential"), "{masked}");
        assert!(masked.contains("error: not logged in"), "{masked}");
    }

    /// A `config.toml` that will not parse goes through the same door, and
    /// `toml` renders the offending source line — which is as likely as any
    /// to be the line holding the token.
    #[test]
    fn a_config_line_that_would_not_parse_loses_its_value_and_keeps_its_key() {
        let masked = without_credentials(
            "TOML parse error at line 4\n  |\n4 | token = \"glpat-C8xV9kQ2mNpR7tZ4wY1bA6sD3fG5hJ0kL2\"\n  |",
        );
        assert!(
            !masked.contains("glpat-C8xV9kQ2mNpR7tZ4wY1bA6sD3fG5hJ0kL2"),
            "{masked}"
        );
        assert!(
            masked.contains("token = "),
            "the key is what names the fault: {masked}"
        );
        assert!(masked.contains("line 4"), "{masked}");
    }

    #[test]
    fn extracts_plain_exec_credential() {
        // Sanity: an unadorned JSON payload still parses (this is
        // what the old `from_slice(buffer)` path used to handle).
        let buf = br#"{
            "kind": "ExecCredential",
            "apiVersion": "client.authentication.k8s.io/v1beta1",
            "status": { "token": "abc123" }
        }"#;
        let cred = extract_exec_credential(buf).expect("clean JSON must parse");
        assert_eq!(cred.status.unwrap().token.as_deref(), Some("abc123"));
    }

    #[test]
    fn skips_prompt_noise_before_json() {
        // Real `kubectl-oidc_login` output under PTY: a "please open
        // this URL" prompt, blank line, then the JSON payload.
        // serde_json::from_slice on the raw buffer fails with
        // "expected value at line 2 column 1" — exactly the user's
        // production error.
        let buf = b"Please visit the following URL to authenticate: https://sso.example.com/realms/demo\n\n{\"kind\":\"ExecCredential\",\"status\":{\"token\":\"tok-after-prompt\"}}";
        let cred = extract_exec_credential(buf).expect("must extract JSON past prompt");
        assert_eq!(
            cred.status.unwrap().token.as_deref(),
            Some("tok-after-prompt")
        );
    }

    #[test]
    fn picks_last_json_when_multiple_objects_present() {
        // Some plugins emit a JSON-shaped progress line mid-run and
        // the real ExecCredential at the end. The final object wins.
        let buf = b"{\"progress\":\"opening browser\"}\n{\"kind\":\"ExecCredential\",\"status\":{\"token\":\"final-token\"}}";
        let cred = extract_exec_credential(buf).expect("must prefer the last JSON block");
        assert_eq!(cred.status.unwrap().token.as_deref(), Some("final-token"));
    }

    #[test]
    fn handles_ansi_control_sequences_before_json() {
        // PTY output sometimes carries terminal control sequences
        // (e.g. clear-line, cursor moves) that contain `[` and other
        // punctuation. Make sure they don't confuse the scanner.
        let buf = b"\x1b[2K\x1b[1G> waiting for login...\x1b[0m\n{\"kind\":\"ExecCredential\",\"status\":{\"token\":\"after-ansi\"}}";
        let cred = extract_exec_credential(buf).expect("must skip ANSI noise");
        assert_eq!(cred.status.unwrap().token.as_deref(), Some("after-ansi"));
    }

    #[test]
    fn errors_when_no_json_object_in_buffer() {
        let buf = b"just plain text, no braces at all\n";
        assert!(extract_exec_credential(buf).is_err());
    }

    #[test]
    fn errors_when_object_starts_but_never_closes() {
        // Truncated child output: `{` without matching `}`. Must not
        // hang or panic; must return an error.
        let buf = b"prefix\n{\"kind\":\"ExecCredential\",\"status\":{\"token\":\"";
        assert!(extract_exec_credential(buf).is_err());
    }

    #[test]
    fn ignores_closing_brace_inside_string_literal() {
        // A `}` inside a JSON string literal must not be mistaken
        // for the end of the object.
        let buf = br#"{"kind":"ExecCredential","status":{"token":"} fake }"}}"#;
        let cred = extract_exec_credential(buf).expect("must respect string literals");
        assert_eq!(cred.status.unwrap().token.as_deref(), Some("} fake }"));
    }

    fn jwt(payload: &str) -> String {
        use base64::Engine;
        let b64 = |raw: &[u8]| base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(raw);
        format!(
            "{}.{}.{}",
            b64(br#"{"alg":"RS256","typ":"JWT"}"#),
            b64(payload.as_bytes()),
            b64(&[7u8; 256])
        )
    }

    /// A token that is not a JWT is still a credential — Rancher issues
    /// `<id>:<secret>` and plenty of clusters take an opaque string. Would
    /// break if the reading refused everything it could not decode.
    #[test]
    fn a_token_that_is_not_a_jwt_is_not_judged() {
        assert_eq!(read_jwt("kubeconfig-u-abc123:xyz789"), TokenReading::Opaque);
        assert_eq!(read_jwt("plain-opaque-token"), TokenReading::Opaque);
        // Three dotted segments, but the first is not a JWT header.
        assert_eq!(read_jwt("one.two.three"), TokenReading::Opaque);
    }

    /// `ConPTY` hands back a rendered screen, and a repaint can put a run of
    /// the token on it twice. The duplicate is as ASCII-graphic and as
    /// whitespace-free as the rest, so `mend_bearer_token` finds nothing —
    /// and the cluster answers the broken credential with a bare 401 that
    /// reads exactly like a rejected login. Would break if a JWT whose
    /// payload no longer decodes were sent anyway.
    #[test]
    fn a_payload_a_console_doubled_is_damage_and_not_a_login_the_cluster_refused() {
        let good = jwt(r#"{"sub":"kirill","exp":33229977600}"#);
        let mut parts = good.split('.');
        let (header, payload, signature) = (
            parts.next().unwrap(),
            parts.next().unwrap(),
            parts.next().unwrap(),
        );
        // The screen showed the middle of the payload a second time.
        let doubled = format!("{header}.{payload}{}.{signature}", &payload[..40]);

        let mut token = doubled.clone();
        assert_eq!(mend_bearer_token(&mut token), TokenShape::Intact);
        assert!(matches!(read_jwt(&doubled), TokenReading::Damaged { .. }));
    }

    /// The other half of the damage: a payload that still decodes, into
    /// something that is not a claim set. A console that overwrote a run of
    /// base64 with a run of its own leaves exactly this. Would break if only
    /// the base64 step were checked.
    #[test]
    fn a_payload_that_decodes_to_something_other_than_claims_is_damage() {
        use base64::Engine;
        let b64 = |raw: &[u8]| base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(raw);
        let token = format!(
            "{}.{}.{}",
            b64(br#"{"alg":"RS256","typ":"JWT"}"#),
            b64(b"Logging in ... done"),
            b64(&[7u8; 256])
        );

        assert!(matches!(read_jwt(&token), TokenReading::Damaged { .. }));
    }

    /// The deadline a plugin does not name is often written inside the token
    /// it returns. Reading it there is what lets a surface say when the
    /// session ends instead of assuming it never does.
    #[test]
    fn an_undamaged_jwt_hands_back_the_deadline_it_carries() {
        let reading = read_jwt(&jwt(r#"{"sub":"kirill","exp":33229977600}"#));

        let TokenReading::Jwt { expires_at } = reading else {
            panic!("a JWT this test built itself has to read as one");
        };
        assert_eq!(expires_at.map(|at| at.timestamp()), Some(33_229_977_600));
    }

    /// A JWT with no `exp` is a JWT with no stated deadline, which is a
    /// different thing from one that has expired.
    #[test]
    fn a_jwt_naming_no_expiry_names_no_deadline() {
        assert_eq!(
            read_jwt(&jwt(r#"{"sub":"kirill"}"#)),
            TokenReading::Jwt { expires_at: None }
        );
    }

    /// A token long enough to fill the console it is drawn on, run through
    /// the real terminal the auth flow uses.
    ///
    /// This is the reported failure reproduced rather than reasoned about.
    /// `ConPTY` is a screen buffer: an `id_token` of a few kilobytes does not
    /// fit an 80x24 console, so the child's bytes reach us only after being
    /// wrapped, scrolled and repainted. Whatever that does to the token, it
    /// leaves it ASCII-graphic and whitespace-free — which is why every check
    /// before this one passed and the cluster answered `Unauthorized` with
    /// nothing to say about why.
    ///
    /// `type`/`cat` is the child on purpose: no shell quoting, and the bytes
    /// on the way in are exactly the bytes in the file.
    /// Run a 3893-character token through the real auth terminal at a given
    /// console width, and hand back what came out the other side.
    async fn token_through_a_console(cols: u16) -> (String, String) {
        use crate::terminal::{AuthExecAdapter, TerminalAdapter};
        use std::collections::HashMap;
        use std::time::Duration;

        // 3893 characters, the length from the report, and non-periodic so a
        // run repeated by a repaint cannot pass for the original.
        let token: String = {
            const ALPHABET: &[u8] =
                b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
            let mut seed: u64 = 0x5eed_1234_9876_abcd;
            (0..3893)
                .map(|_| {
                    seed = seed.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1);
                    ALPHABET[(seed >> 33) as usize % ALPHABET.len()] as char
                })
                .collect()
        };
        let payload = format!(
            r#"{{"kind":"ExecCredential","apiVersion":"client.authentication.k8s.io/v1beta1","status":{{"token":"{token}"}}}}"#
        );

        let path = std::env::temp_dir().join(format!("rubick-cred-{}.json", uuid::Uuid::new_v4()));
        std::fs::write(&path, payload.as_bytes()).expect("the test writes its own input");
        let shown = path.to_string_lossy().to_string();

        let (command, args) = if cfg!(windows) {
            (
                "cmd.exe".to_string(),
                vec!["/C".into(), "type".into(), shown],
            )
        } else {
            ("/bin/cat".to_string(), vec![shown])
        };
        let mut adapter = AuthExecAdapter::new(command, args, HashMap::new());
        let collected = adapter.collected_stdout();
        let exited = adapter.last_exit_status();

        adapter.connect().await.expect("the child has to start");
        // `ConPTY` opens by asking the terminal where the cursor is (`ESC[6n`)
        // and does not get on with the child until something answers. In the
        // app xterm answers; here nothing would, and the plugin would sit
        // there printing nothing until the flow timed out.
        //
        // Only `ConPTY` asks. A Unix pty asks nothing, and `cat FILE` never
        // reads stdin — so on Unix this write reaches only the line
        // discipline, which echoes it (`^[[1;1R`) back into the same stream
        // the reader is collecting and, under load, into the middle of the
        // token. Answer only where the question is actually asked.
        #[cfg(windows)]
        adapter
            .write_input(b"\x1b[1;1R")
            .await
            .expect("the console asked where the cursor is");
        adapter
            .resize(cols, 24)
            .await
            .expect("the console takes the width it is given");
        // The same drain the adapter's own tests use: stopping at
        // `is_running` loses what the console still had to hand over.
        adapter.drain_to_exit(Duration::from_secs(30)).await;
        adapter.close().await.expect("close");
        let _ = std::fs::remove_file(&path);

        let buffer = collected.lock().clone();
        let seen = String::from_utf8_lossy(&buffer);
        println!(
            "console handed back {} bytes, exit {:?}: {}",
            buffer.len(),
            exited.lock(),
            seen.chars().take(600).collect::<String>().escape_debug()
        );
        let credential = extract_exec_credential(&buffer).unwrap_or_else(|why| {
            panic!("no credential in {} bytes of console: {why}", buffer.len())
        });
        let mut got = credential
            .status
            .and_then(|status| status.token)
            .expect("the payload names a token");
        mend_bearer_token(&mut got);
        (token, got)
    }

    /// The reported failure, reproduced. `ConPTY` is a screen buffer: an
    /// `id_token` of a few kilobytes does not fit an 80-column console, so
    /// what reaches us has been wrapped and repainted first. Whatever that
    /// does, it leaves the token ASCII-graphic and whitespace-free — which is
    /// why every check before this one passed and the cluster answered
    /// `Unauthorized` with nothing to say about why.
    #[tokio::test]
    async fn a_token_longer_than_the_console_survives_being_drawn_on_it() {
        let (sent, got) = token_through_a_console(80).await;

        assert_eq!(
            got,
            sent,
            "the console changed the token: {} characters came back where {} went in",
            got.len(),
            sent.len()
        );
    }

    #[cfg(windows)]
    /// A plugin that asks where the cursor is, with nobody but us to answer.
    ///
    /// `ConPTY` does not get on with the child until `ESC[6n` is answered, and
    /// a silent renewal opens no pane — so xterm, the answerer in the app, is
    /// not there. 4.14.0 moved the answer into the adapter's reader thread and
    /// shipped it without once running it on Windows: every test in
    /// `terminal::adapters::auth_exec` is `#[cfg(unix)]`, and the two console
    /// tests above hand the answer in themselves before the child asks. This
    /// is that fix, executed, with nothing written to the child at all.
    #[tokio::test]
    async fn a_credential_behind_a_cursor_query_needs_nobody_to_answer_but_us() {
        use crate::terminal::{AuthExecAdapter, TerminalAdapter};
        use std::collections::HashMap;
        use std::time::Duration;

        const TOKEN: &str = "token-behind-a-cursor-query";
        let payload = format!(
            "\u{1b}[6n{{\"kind\":\"ExecCredential\",\"apiVersion\":\"client.authentication.k8s.io/v1beta1\",\"status\":{{\"token\":\"{TOKEN}\"}}}}"
        );
        let path = std::env::temp_dir().join(format!("rubick-ask-{}.json", uuid::Uuid::new_v4()));
        std::fs::write(&path, payload.as_bytes()).expect("the test writes its own input");

        let mut adapter = AuthExecAdapter::new(
            "cmd.exe".to_string(),
            vec![
                "/C".into(),
                "type".into(),
                path.to_string_lossy().to_string(),
            ],
            HashMap::new(),
        );
        let collected = adapter.collected_stdout();
        adapter.connect().await.expect("the child has to start");

        let ceiling = Duration::from_secs(super::super::SILENT_FLOW_TIMEOUT_SECS);
        let started = std::time::Instant::now();
        adapter.drain_to_exit(ceiling).await;
        let took = started.elapsed();
        adapter.close().await.expect("close");
        let _ = std::fs::remove_file(&path);

        let buffer = collected.lock().clone();
        let credential = extract_exec_credential(&buffer).unwrap_or_else(|why| {
            panic!(
                "nothing came back in {took:?} from {} bytes: {why}",
                buffer.len()
            )
        });
        assert_eq!(
            credential.status.and_then(|status| status.token).as_deref(),
            Some(TOKEN)
        );
        assert!(
            took < ceiling,
            "the child was still held at the silent flow's ceiling: {took:?}"
        );
    }

    /// The same token down a console wide enough that no line of it wraps.
    /// If this one comes back whole while the 80-column one does not, the
    /// wrapping is the damage and a console kept wide is the cure.
    #[tokio::test]
    async fn a_token_that_never_wraps_comes_back_whole() {
        let (sent, got) = token_through_a_console(8192).await;

        assert_eq!(
            got,
            sent,
            "a console that never wrapped still changed the token: {} characters came back where {} went in",
            got.len(),
            sent.len()
        );
    }
}
