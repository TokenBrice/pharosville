import { useEffect } from "react";
import { ArrivalShell } from "@/components/arrival-shell";
import { SectionErrorBoundary } from "@/components/section-error-boundary";
import { PharosVilleClient } from "./client";
import { resetPosterState } from "./harbour/app/poster";

/** The arrival shell stands above the poster, but a revealed page (data-pv-live) fades it out: go back to the arrival. */
function RootFailure() {
  useEffect(resetPosterState, []);
  return (
    <ArrivalShell
      stage="The harbour could not render. Open Pharos analytics, or reload this page to retry."
      action={<button type="button" onClick={() => window.location.reload()}>Reload harbour</button>}
    />
  );
}

export function App() {
  return (
    <main data-pharosville-route tabIndex={-1}>
      <h1 id="pharosville-heading" className="sr-only">PharosVille</h1>
      <SectionErrorBoundary name="PharosVille" fallback={() => <RootFailure />}>
        <PharosVilleClient />
      </SectionErrorBoundary>
    </main>
  );
}
