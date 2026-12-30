"use client";
import { lazy, Suspense, useState } from "react";
import type { ComponentType } from "react";
import { ArrivalModuleFailure, ArrivalShell } from "./components/arrival-shell";
import { reportClientError } from "./error-reporter";

/** The lazy harbour (nothing loads until it renders); a failed chunk is reported and replaced, so the next admission asks again. */
const lazyHarbour = () => lazy<ComponentType>(() => (
  import("./harbour/app/harbour-app").then(
    (mod) => ({ default: mod.HarbourApp }),
    () => {
      currentHarbour = lazyHarbour();
      reportClientError("render", { code: "module-load" }, "harbour-app-load");
      return { default: ArrivalModuleFailure };
    },
  )
));
let currentHarbour = lazyHarbour();

/** One admission: it keeps the harbour it mounted with, a failed one included. */
export function PharosVilleClient() {
  const [HarbourApp] = useState(() => currentHarbour);
  return (
    <Suspense fallback={<ArrivalShell stage="Raising the harbour." />}>
      <HarbourApp />
    </Suspense>
  );
}
