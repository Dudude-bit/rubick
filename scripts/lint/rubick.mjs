const COLOUR =
  /(^|[^a-z0-9-])(bg|text|border|ring|fill|stroke|from|via|to)-(red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose|slate|gray|zinc|neutral|stone|white|black)([-/][0-9]{1,3})?(?![a-z0-9-])/;
const THEME_BRANCH = /(^|[^a-z0-9-])dark:/;
const LEGACY_TOKEN =
  /(^|[^a-z0-9-])(bg|text|border|ring|fill|stroke|from|via|to)-(background|foreground|card|popover|primary|secondary|muted|accent|destructive|input|border|ring)(-foreground)?(?![a-z0-9-])/;
const VENDOR_PATH = /(^|\/)integrations\/[^-]/;
const OVERLAY_SCROLLBAR =
  /(^|[^a-z0-9-])(scrollbar-thin(?![a-z0-9-])|\[scrollbar-width:(?!none\])|\[scrollbar-color:(?!auto\]))/;
const OFF_SCALE_TEXT =
  /(^|[^a-z0-9-])text-(\[[0-9.]+(px|rem)\]|sm|base|lg|[2-9]?xl)(?![a-z0-9-])/;
const INTERVAL_KEY = /^refetchInterval(InBackground)?$/;
const STORE_FILE =
  /(^|[/\\])stores[/\\](?:[^/\\]+[/\\])*[^/\\]+(?<!\.test)\.tsx?$/;

/** A rule that reports `message` on every node `test` accepts, for each node type listed. */
function guard(types, test, message) {
  return {
    meta: { type: "problem", messages: { refused: message } },
    create(context) {
      const check = (node) => {
        if (test(node)) context.report({ node, messageId: "refused" });
      };
      return Object.fromEntries(types.map((type) => [type, check]));
    },
  };
}

const stringMatching = (pattern) => (node) =>
  typeof node.value === "string" && pattern.test(node.value);

const overlayScrollbar = (node) => {
  if (node.type === "Property") {
    const key = node.key?.name ?? node.key?.value;
    const value = node.value?.value;
    return (
      (key === "scrollbarWidth" && value !== "none") ||
      (key === "scrollbarColor" && value !== "auto")
    );
  }
  const text = node.type === "TemplateElement" ? node.value?.raw : node.value;
  return typeof text === "string" && OVERLAY_SCROLLBAR.test(text);
};

const sourceMatching = (pattern) => (node) =>
  node.source?.type === "Literal" && stringMatching(pattern)(node.source);

/** A key type any string gets through: `string`, or a union holding it. */
const takesString = (type) =>
  type?.type === "TSStringKeyword" ||
  (type?.type === "TSUnionType" && type.types.some(takesString));

/** `Record<string, …>` named by `name` with `args`, however it is reached. */
const recordOfString = (name, args) =>
  name === "Record" && takesString(args?.params?.[0]);

const keyedByString = (node) => {
  const args = node.typeArguments ?? node.typeParameters;
  switch (node.type) {
    case "TSIndexSignature":
      return takesString(node.parameters?.[0]?.typeAnnotation?.typeAnnotation);
    // `interface S extends Record<string, …>`, or a class implementing one.
    case "TSInterfaceHeritage":
    case "TSClassImplements":
      return recordOfString(node.expression?.name, args);
    default:
      return recordOfString(node.typeName?.name, args);
  }
};

export default {
  meta: { name: "rubick" },
  rules: {
    // 45 hand-written intervals made an idle app cost the API server ~1000
    // requests a minute; useLiveQuery stops polling a screen nobody sees.
    "no-refetch-interval": guard(
      ["Property", "TSPropertySignature"],
      (node) => INTERVAL_KEY.test(node.key?.name ?? ""),
      "Do not set refetchInterval. Use useLiveQuery({ refresh: '<rate>' }); the rates live in src/ui/lib/refresh.ts, and going through the hook is what stops a screen nobody is looking at from polling and what keeps the freshness badge honest about a backed-off query."
    ),
    "no-raw-colour": guard(
      ["Literal"],
      stringMatching(COLOUR),
      "Use a role token (bg-canvas, text-fg-mut, text-ok, text-err, ...) instead of a raw Tailwind colour."
    ),
    "no-theme-branch": guard(
      ["Literal"],
      stringMatching(THEME_BRANCH),
      "Do not branch on the theme in a component. Role tokens already resolve per theme in index.css."
    ),
    // The scaffold's palette still resolves, so nothing breaks: the component
    // just quietly leaves the design system.
    "no-legacy-token": guard(
      ["Literal"],
      stringMatching(LEGACY_TOKEN),
      "Legacy shadcn token. Use a role token: bg-canvas / bg-raise, border-hair, bg-hover, bg-sel, text-fg / text-fg-mid / text-fg-mut / text-fg-fnt, text-ok / text-warn / text-err / text-info."
    ),
    // cert-manager landed twice, in two systems, because nothing refused the
    // second import. Files inside the folder reach each other relatively.
    "no-vendor-import": guard(
      [
        "ImportDeclaration",
        "ImportExpression",
        "ExportNamedDeclaration",
        "ExportAllDeclaration",
      ],
      sourceMatching(VENDOR_PATH),
      "Ask for a facet, not for a vendor: import { useCapability, useCrdView, flavourOf, ... } from '@/integrations'. Nothing outside src/ui/integrations/ names a vendor."
    ),
    // statusRole() looks the status up in a table of English keys and falls
    // back to neutral, so a translated one greys every badge with tests green.
    "status-is-a-code": guard(
      ["JSXAttribute"],
      (node) =>
        node.name?.name === "status" &&
        node.value?.type === "JSXExpressionContainer" &&
        node.value.expression?.type === "CallExpression" &&
        /^(t|translate)$/.test(node.value.expression.callee?.name ?? ""),
      "StatusBadge's `status` decides the colour by table lookup, so it must stay the untranslated code. Put the translated text in children: <StatusBadge status={code}>{label}</StatusBadge>."
    ),
    // WebKitGTK drew these as an overlay that took the clicks on the last
    // 14 px of every menu and list while it was not even drawn.
    "no-overlay-scrollbar": guard(
      ["Literal", "TemplateElement", "Property"],
      overlayScrollbar,
      "Use scrollbar-lane. The thin utility, or any scrollbar-width or scrollbar-color, hands WebKit its overlay scrollbar, which takes the pointer over the last 14 px of the scroller while it is not drawn, so whatever sits there ignores clicks."
    ),
    // 942 one-off sizes in eleven steps made sibling lines differ by half a
    // pixel; the scale has five.
    "type-scale": guard(
      ["Literal", "TemplateElement"],
      (node) => {
        const text =
          node.type === "TemplateElement" ? node.value?.raw : node.value;
        return typeof text === "string" && OFF_SCALE_TEXT.test(text);
      },
      "Use the type scale from index.css: text-micro (10px), text-caption (11px), text-xs (12px), text-title (13px), text-display (15px)."
    ),
    // `__proto__` and `constructor` are names a reader can give a context:
    // assigned into a plain object the first sets its prototype, and read
    // the second hands back Object. A store that persists one did both.
    "store-records-are-named": {
      meta: {
        type: "problem",
        messages: {
          refused:
            "A store's record keyed by a string is a Named<T> from @/lib/named, read and written through entryOf, withEntry and withoutEntry. A plain object answers `constructor` from its prototype, and assigning `__proto__` sets the prototype instead of an entry.",
        },
      },
      create(context) {
        if (!STORE_FILE.test(context.filename)) return {};
        const check = (node) => {
          if (keyedByString(node))
            context.report({ node, messageId: "refused" });
        };
        return {
          TSTypeReference: check,
          TSIndexSignature: check,
          TSInterfaceHeritage: check,
          TSClassImplements: check,
        };
      },
    },
    // The OS paints it: in a dark window it opens white. Reported an hour
    // after a release.
    "no-native-select": guard(
      ["JSXOpeningElement"],
      (node) => node.name?.name === "select",
      "Use the shared Select from components/ui/select. A native <select> is painted by the OS and does not follow the app's theme."
    ),
  },
};
