/** The edge resolved aliases for the original document URL only. */
let initialSearch: string | undefined;
export function edgeSubject(element: Element | null, search: string): string | null {
  if (!element?.hasAttribute("data-pv-sel")) return null;
  if (initialSearch == null) {
    const navigation = performance.getEntriesByType?.("navigation")[0];
    initialSearch = navigation ? new URL(navigation.name).search : location.search;
  }
  return search === initialSearch ? element.getAttribute("data-pv-sel") : null;
}
