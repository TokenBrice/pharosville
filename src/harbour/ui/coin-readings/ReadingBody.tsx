import type { PanelEndpointKey } from "@shared/lib/pharosville-panel-endpoints";
import type { PanelReading } from "../../data/panel-fetch";
import { Backing } from "./Backing";
import { DepegHistory } from "./DepegHistory";
import { Liquidity } from "./Liquidity";

/**
 * A reading's figures and engravings. A lazy chunk of its own (ReadingContent loads it beside the reading's own request),
 * so the folio's detail bundle carries none of the three until a visitor opens one.
 */
export function ReadingBody({ endpoint, result, id, supply, active }: { endpoint: PanelEndpointKey; result: PanelReading<PanelEndpointKey>; id: string; supply: number | null; active: boolean }) {
  if (endpoint === "depegEvents") return <DepegHistory data={(result as PanelReading<"depegEvents">).data!} active={active} />;
  if (endpoint === "stablecoinReserves") return <Backing data={(result as PanelReading<"stablecoinReserves">).data!} unverified={result.reason === "unverified-source" || result.sourceUpdatedAtMs == null} />;
  return <Liquidity data={(result as PanelReading<"dexLiquidity">).data!} id={id} supply={supply} />;
}
