import { expect, it } from "vite-plus/test";

import type { ConfigData } from "@/generated/types";
import { testQueryClient } from "@/test/render";
import { heldUnder } from "./config-data";
import { queryKeys } from "./query-keys";

/** The first read displayed __proto__ correctly but a refetch lost the updated value in the cache. */
it("keeps a ConfigMap's own keys across reads while sharing unchanged values", async () => {
  const client = testQueryClient();
  const queryKey = queryKeys.configMapData("shop", "app");
  const read = async (value: string) => {
    await client.fetchQuery({
      queryKey,
      queryFn: async () => ({
        values: { ["__proto__"]: value },
        withheld: {},
        binary: {},
      }),
    });
    return client.getQueryData<ConfigData>(queryKey)!;
  };
  const first = await read("before");
  const second = await read("after");
  expect(heldUnder(second, "__proto__").value).toBe("after");
  expect(second.binary).toBe(first.binary);
  expect(await read("after")).toBe(second);
});

/** A nullable constructor field in a CRD is data, never the object's class. */
it("refreshes a custom resource whose spec includes a null constructor", () => {
  const client = testQueryClient();
  const queryKey = queryKeys.customResource("widgets.demo.io", "shop", "cart");
  const spec = (count: number) => ({
    constructor: null,
    ["__proto__"]: { count },
    config: { version: 1 },
  });
  const save = (count: number) =>
    client.setQueryData<ReturnType<typeof spec>>(queryKey, spec(count))!;
  const first = save(1);
  const changed = save(2);
  expect(changed.config).toBe(first.config);
  expect(JSON.parse(JSON.stringify(changed))).toEqual({
    constructor: null,
    ["__proto__"]: { count: 2 },
    config: { version: 1 },
  });
  expect(save(2)).toBe(changed);
});
