import { useEffect, useState } from "react";

import { useT } from "@/i18n/useT";
import { WITHHELD_MARKER } from "@/lib/withheld";

/** Reading ordinary rows never needs a YAML parser. A pending check must block Save. */
export function useWithheldReader(text: string) {
  const t = useT();
  const needed = text.includes(WITHHELD_MARKER);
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
