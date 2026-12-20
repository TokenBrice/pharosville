import { lazy, Suspense, useEffect, useState } from "react";
import dead from "@shared/data/dead-stablecoins.json";
import type { DeadStablecoin } from "@shared/types/market";
import { parseRestrikeSearch } from "@shared/lib/selection-link";
import prelaunch from "../data/prelaunch.json";
import { installDeadRecords } from "../model/obituary";
import { installYardBook } from "./yard";
import { Ledger } from "./Ledger";
import { SidePanel } from "./Panel";
import { Search } from "./Search";
import { useStore } from "./hooks";
import { COMPARE_EVENT } from "./panel-actions/CompareAction";

// All metadata is present before any detail component mounts (including the first keyboard action).
installDeadRecords(dead as DeadStablecoin[]);
installYardBook(prelaunch.coins);

const CompareHost = lazy(() => import("./CompareFolio").then((m) => ({ default: m.CompareHost })));
type ProofPress = { setProofLens?: (lens: string) => void };

export default function DetailPanels({ closeLedger, closePanel, closeSearch }: {
  closeLedger: () => void;
  closePanel: () => void;
  closeSearch: () => void;
}) {
  const store = useStore();
  // the Comparison Folio's chunk loads only for a `?cmp=` link or the first Compare
  const [compare, setCompare] = useState(() => /[?&]cmp=/.test(location.search));
  // A Restrike (`?restrike=` + `?lens=`), read once when the detail chunk warms after the world reveal, re-frames the
  // exact plate another visitor pulled.
  useEffect(() => {
    const arm = () => setCompare(true);
    addEventListener(COMPARE_EVENT, arm);
    const restrike = parseRestrikeSearch(location.search);
    if (restrike && store.ctx) {
      store.stopAutomation();
      store.moveTo(restrike.pose);
      if (restrike.lens) (store.ctx.services.get("post")?.woodblock as ProofPress | null | undefined)?.setProofLens?.(restrike.lens);
    }
    return () => removeEventListener(COMPARE_EVENT, arm);
  }, [store]);
  return <>
    <Ledger onClose={closeLedger} /><SidePanel onClose={closePanel} /><Search onClose={closeSearch} />
    {compare && <Suspense fallback={null}><CompareHost /></Suspense>}
  </>;
}
