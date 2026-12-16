/** Modals (settings, command palette), menus, suggestion lists, hover popovers. */
const POPUP_SELECTOR =
	".modal-container, .menu, .suggestion-container, .prompt, .popover, .hover-popover";
const BASES_SELECTOR = ".bases-view";
const GRAPH_SELECTOR =
	'.workspace-leaf-content[data-type="graph"], .workspace-leaf-content[data-type="localgraph"]';
/** The central editor area, without the left and right sidebars. */
const MAIN_AREA_SELECTOR = ".workspace-split.mod-root";

export interface IgnoreZoneSettings {
	ignoreInPopups: boolean;
	ignoreInBases: boolean;
	ignoreInGraphViews: boolean;
	ignoreInScrollableAreas: boolean;
	onlyInMainArea: boolean;
	extraIgnoreSelectors: string;
}

/** True when a swipe that starts on this target should not run a command. */
export function isInIgnoredZone(
	target: EventTarget | null,
	settings: IgnoreZoneSettings
): boolean {
	if (!(target instanceof Element)) return false;

	if (settings.ignoreInPopups && target.closest(POPUP_SELECTOR)) return true;
	if (settings.ignoreInBases && target.closest(BASES_SELECTOR)) return true;
	if (settings.ignoreInGraphViews && target.closest(GRAPH_SELECTOR)) return true;
	if (settings.onlyInMainArea && !target.closest(MAIN_AREA_SELECTOR)) return true;
	if (matchesExtraSelector(target, settings.extraIgnoreSelectors)) return true;
	if (settings.ignoreInScrollableAreas && isInSidewaysScroller(target)) return true;

	return false;
}

function matchesExtraSelector(target: Element, selectors: string): boolean {
	for (const sel of selectors.split(",")) {
		const trimmed = sel.trim();
		if (!trimmed) continue;
		try {
			if (target.closest(trimmed)) return true;
		} catch {
			// Invalid selector typed in settings: skip it.
		}
	}
	return false;
}

/** True when the target or an ancestor can scroll left and right. */
function isInSidewaysScroller(target: Element): boolean {
	for (let node: Element | null = target; node; node = node.parentElement) {
		if (node.scrollWidth <= node.clientWidth + 1) continue;
		const overflowX = getComputedStyle(node).overflowX;
		if (overflowX === "auto" || overflowX === "scroll") return true;
	}
	return false;
}
