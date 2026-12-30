use std::collections::BTreeSet;

use k8s_gui_lib::mcp::context::validate_context_name;

#[test]
/// A context request must name one of the loaded kubeconfig contexts.
fn a_context_name_is_accepted_only_when_it_is_known_and_nonempty() {
    let known = BTreeSet::from(["kind-rubick-gui".to_string()]);

    assert!(validate_context_name("kind-rubick-gui", &known).is_ok());
    assert!(validate_context_name("", &known).is_err());
    assert!(validate_context_name("missing", &known).is_err());
}
