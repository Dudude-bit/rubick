import { useEffect, useMemo, useState } from "react";

import { useT } from "@/i18n/useT";
import { mayHoldMarker, WITHHELD_MARKER } from "@/lib/withheld";

/** Reading ordinary rows never needs a YAML parser. A pending check must block Save. */
export function useWithheldReader(text: string) {
  const t = useT();
  const needed = mayHoldMarker(text);
  const [reader, setReader] = useState<
    typeof import("../-yaml/manifest-reads") | null
  >();
  useEffect(() => {
    if (needed && reader === undefined) {
      void import("../-yaml/manifest-reads").then(setReader, () =>
        setReader(null)
      );
    }
  }, [needed, reader]);
  if (!needed) return {};
  if (reader === undefined) return { notice: t("action", "readingEllipsis") };
  if (reader === null)
    return { notice: t("action", "withheldCheckUnavailable") };
  return { reader };
}

export function useWithheldDocumentWarning(text: string, warning: string) {
  const literal = text.includes(WITHHELD_MARKER);
  const { reader, notice } = useWithheldReader(literal ? "" : text);
  const hidden = useMemo(() => reader?.withheldInFile(text), [reader, text]);
  return notice ?? (literal || hidden ? warning : undefined);
}
