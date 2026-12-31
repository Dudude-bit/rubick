import { Gauge } from "lucide-react";
import { defineVendor, pageCount } from "../registry";
import { crd } from "./crd";
import {
  fetchPicture,
  PICTURE_KEY,
  SCALED_JOBS_CRD,
  SCALED_OBJECTS_CRD,
  scalersFor,
} from "./data";
import { relatedTo } from "./related";
import { reportOf } from "./report";
import { hasFailure } from "./model";

export function selectKedaCount(
  picture: Awaited<ReturnType<typeof fetchPicture>>
) {
  return picture.unread.some(
    (entry) => entry.crd === SCALED_OBJECTS_CRD || entry.crd === SCALED_JOBS_CRD
  )
    ? null
    : picture.scaledObjects.length + picture.scaledJobs.length;
}

export { hasFailure };

export default defineVendor({
  id: "keda",
  name: "KEDA",
  extension: {
    gives: "kedaGives",
    icon: Gauge,
    operator: true,
  },
  provides: {
    "workload.scaler": scalersFor,
    "object.related": relatedTo,
    "object.report": reportOf,
  },
  page: {
    count: pageCount({
      queryKey: PICTURE_KEY,
      queryFn: () => fetchPicture(),
      select: selectKedaCount,
      tone: (picture) =>
        picture.unread.length > 0
          ? "unchecked"
          : hasFailure([...picture.scaledObjects, ...picture.scaledJobs])
            ? "err"
            : null,
      staleTime: 60_000,
    }),
    load: () => import("./page"),
    gate: { crd: SCALED_OBJECTS_CRD, namespaced: true },
    answers: { "workload.scaler": "?tab=scaledobjects" },
  },
  crd,
});
