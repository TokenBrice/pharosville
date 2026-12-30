import { optionalLazy } from "./OptionalLazy";
import { Suspense, useEffect, useState } from "react";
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

const CompareHost = optionalLazy<object>(() => import("./CompareFolio").then((m) => ({ default: m.CompareHost })));
const consumedRestrike = new WeakSet<object>();

export default function DetailPanels({ closeLedger, closePanel, closeSearch }: {
  closeLedger: () => void;
  closePanel: () => void;
  closeSearch: () => void;
}) {
  const store = useStore();
  // the Comparison Folio's chunk loads only for a `?cmp=` link or the first Compare
  const [compare, setCompare] = useState(() => /[?&]cmp=/.test(location.search));
  // A Restrike (`?restrike=` + `?lens=`), applied at most once per store when no user input has occurred yet,
  // through the store's proof owner so NauticalInstruments and Postcard stay in sync.
  useEffect(() => {
    const arm = () => setCompare(true);
    const onPop = () => { if (new URLSearchParams(location.search).has("cmp")) arm(); };
    addEventListener("popstate", onPop);
    addEventListener(COMPARE_EVENT, arm);
    const restrike = parseRestrikeSearch(location.search);
    if (restrike && store.ctx && !consumedRestrike.has(store)) {
      consumedRestrike.add(store);
      const rig = store.ctx.rig as { inputEpoch?: number } | undefined;
      if ((rig?.inputEpoch ?? 0) === 0) {
        store.stopAutomation();
        store.moveTo(restrike.pose);
        if (restrike.lens) store.setProofLens(restrike.lens);
      }
    }
    return () => { removeEventListener("popstate", onPop); removeEventListener(COMPARE_EVENT, arm); };
  }, [store]);
  return <>
    <Ledger onClose={closeLedger} /><SidePanel onClose={closePanel} /><Search onClose={closeSearch} />
    {compare && <Suspense fallback={null}><CompareHost /></Suspense>}
  </>;
}
