import {
	App,
	ItemView,
	Plugin,
	PluginSettingTab,
	Setting,
	SliderComponent,
	TextComponent,
} from "obsidian";
import { IgnoreZoneSettings, isInIgnoredZone } from "./ignore-zones";

/* -------------------------------------------------------------------------- */
/*  Obsidian internals                                                         */
/* -------------------------------------------------------------------------- */

interface ObsidianCommand {
	id: string;
	name: string;
}

interface CommandsManager {
	commands: Record<string, ObsidianCommand>;
	executeCommandById: (id: string) => boolean;
}

function getCommandsManager(app: App): CommandsManager {
	// app.commands is undocumented but stable — cast through unknown to avoid any
	return (app as unknown as { commands: CommandsManager }).commands;
}

/* -------------------------------------------------------------------------- */
/*  Settings                                                                   */
/* -------------------------------------------------------------------------- */

interface SwipeGestureSettings extends IgnoreZoneSettings {
	leftCommandId: string;
	rightCommandId: string;
	dominanceRatio: number;
	minDeltaX: number;
	invert: boolean;
	gestureGapMs: number;
}

const DEFAULT_SETTINGS: SwipeGestureSettings = {
	leftCommandId: "app:go-back",
	rightCommandId: "app:go-forward",
	dominanceRatio: 1.2,
	minDeltaX: 5,
	invert: false,
	ignoreInPopups: true,
	ignoreInBases: true,
	ignoreInScrollableAreas: true,
	onlyInMainArea: false,
	gestureGapMs: 250,
	extraIgnoreSelectors: "",
};

/** Sideways movement (px per event) at which a momentum tail counts as nearly stopped. */
const TAIL_SETTLED_DX = 2;

/* -------------------------------------------------------------------------- */
/*  Plugin                                                                     */
/* -------------------------------------------------------------------------- */

export default class SwipeGesturesPlugin extends Plugin {
	settings!: SwipeGestureSettings;

	private cooldownUntil = 0;
	/* One gesture = a stream of wheel events with no pause longer than gestureGapMs. */
	private lastWheelAt = 0;
	private gestureChecked = false;
	private gestureDone = false;
	/* After a swipe fires, set once its momentum tail has nearly stopped. */
	private tailSettled = false;
	private overlayEl: HTMLDivElement | null = null;
	private overlayFadeTimer: number | null = null;

	async onload() {
		await this.loadSettings();
		this.registerDomEvent(
			activeDocument,
			"wheel",
			(evt: WheelEvent) => this.handleWheel(evt),
			{ capture: true, passive: true }
		);
		this.addSettingTab(new SwipeGestureSettingTab(this.app, this));
	}

	onunload() {
		this.overlayEl?.remove();
	}

	private handleWheel(evt: WheelEvent) {
		const now = Date.now();

		// A pause longer than the gesture gap starts a new gesture.
		if (now - this.lastWheelAt > this.settings.gestureGapMs) {
			this.startNewGesture();
		}
		this.lastWheelAt = now;

		const absX = Math.abs(evt.deltaX);
		const absY = Math.abs(evt.deltaY);

		// With the pointer still, the macOS momentum tail fades out over seconds
		// without a pause, and the next swipe starts while it is still running.
		// The tail fades to 1–2 px per event; a new swipe jumps back up.
		if (this.gestureDone) {
			if (absX <= TAIL_SETTLED_DX) {
				this.tailSettled = true;
			} else if (this.tailSettled && absX >= this.settings.minDeltaX) {
				this.startNewGesture();
			}
		}

		// Fire at most once per gesture, so the macOS momentum tail can't fire again.
		if (this.gestureDone) return;
		// Ctrl + wheel is pinch-to-zoom on a trackpad.
		if (evt.ctrlKey) return;
		if (now < this.cooldownUntil) return;

		if (absX < this.settings.minDeltaX) return;
		if (absX <= absY * this.settings.dominanceRatio) return;

		// Check where the gesture happens once, on its first horizontal event.
		if (!this.gestureChecked) {
			this.gestureChecked = true;
			if (isInIgnoredZone(evt.target, this.settings)) {
				this.gestureDone = true;
				return;
			}
		}

		let swipedRight = evt.deltaX > 0;
		if (this.settings.invert) swipedRight = !swipedRight;

		const direction = swipedRight ? "right" : "left";
		const commandId = swipedRight
			? this.settings.rightCommandId
			: this.settings.leftCommandId;

		this.showOverlay(direction);
		if (commandId) getCommandsManager(this.app).executeCommandById(commandId);

		this.gestureDone = true;
		this.cooldownUntil = now + 600;
	}

	private startNewGesture() {
		this.gestureChecked = false;
		this.gestureDone = false;
		this.tailSettled = false;
	}

	private getNoteBounds(): DOMRect | null {
		const view = this.app.workspace.getActiveViewOfType(ItemView);
		if (!view) return null;
		const viewContent = view.containerEl.querySelector(".view-content");
		const target = viewContent ?? view.containerEl;
		return (target as HTMLElement).getBoundingClientRect();
	}

	private showOverlay(direction: "left" | "right") {
		if (!this.overlayEl) {
			this.overlayEl = activeDocument.body.createDiv({
				attr: { id: "swipe-gesture-overlay" },
			});
		}

		const el = this.overlayEl;
		el.textContent = direction === "left" ? "‹" : "›";

		if (this.overlayFadeTimer !== null) {
			window.clearTimeout(this.overlayFadeTimer);
			this.overlayFadeTimer = null;
		}

		const bounds = this.getNoteBounds();
		el.style.removeProperty("left");
		el.style.removeProperty("right");
		if (bounds) {
			if (direction === "left") {
				el.style.left = `${bounds.left}px`;
			} else {
				el.style.right = `${window.innerWidth - bounds.right}px`;
			}
		}

		el.classList.remove("visible", "fade-out", "left", "right");
		void el.offsetWidth;
		el.classList.add(direction, "visible");

		this.overlayFadeTimer = window.setTimeout(() => {
			el.classList.remove("visible");
			el.classList.add("fade-out");
			this.overlayFadeTimer = null;
		}, 350);
	}

	async loadSettings() {
		const saved = await this.loadData() as Partial<SwipeGestureSettings>;
		this.settings = Object.assign({}, DEFAULT_SETTINGS, saved);
	}

	async saveSettings() {
		await this.saveData(this.settings);
	}
}

/* -------------------------------------------------------------------------- */
/*  Settings tab                                                               */
/* -------------------------------------------------------------------------- */

class SwipeGestureSettingTab extends PluginSettingTab {
	plugin: SwipeGesturesPlugin;

	constructor(app: App, plugin: SwipeGesturesPlugin) {
		super(app, plugin);
		this.plugin = plugin;
	}

	private commandOptions(): Record<string, string> {
		const all = getCommandsManager(this.app).commands;
		const options: Record<string, string> = { "": "— Do nothing —" };
		Object.values(all)
			.sort((a, b) => a.name.localeCompare(b.name))
			.forEach((cmd) => (options[cmd.id] = cmd.name));
		return options;
	}

	private addSliderWithInput(
		setting: Setting,
		opts: {
			min: number;
			max: number;
			step: number;
			get: () => number;
			set: (v: number) => void;
		}
	) {
		const { min, max, step } = opts;
		const decimals = step < 1 ? (String(step).split(".")[1] ?? "").length : 0;
		let slider!: SliderComponent;
		let text!: TextComponent;

		setting
			.addSlider((s) => {
				slider = s
					.setLimits(min, max, step)
					.setValue(opts.get())
					// Only commit on release, not on every drag tick,
					// otherwise each pixel of movement writes settings to disk and the drag feels laggy.
					.setInstant(false)
					.onChange(async (v) => {
						opts.set(v);
						text.setValue(v.toFixed(decimals));
						await this.plugin.saveSettings();
					});
			})
			.addText((t) => {
				text = t;
				t.inputEl.type = "number";
				t.inputEl.step = String(step);
				t.inputEl.addClass("swipe-gesture-value-input");
				t.setValue(opts.get().toFixed(decimals)).onChange(async (v) => {
					if (v.trim() === "") return; // still typing — don't snap to min yet
					const num = Number(v);
					if (Number.isNaN(num)) return;
					const clamped = Math.min(max, Math.max(min, num));
					opts.set(clamped);
					slider.setValue(clamped);
					await this.plugin.saveSettings();
				});
			});
	}

	private addToggle(
		name: string,
		desc: string,
		key: "ignoreInPopups" | "ignoreInBases" | "ignoreInScrollableAreas" | "onlyInMainArea"
	) {
		new Setting(this.containerEl)
			.setName(name)
			.setDesc(desc)
			.addToggle((t) =>
				t.setValue(this.plugin.settings[key]).onChange(async (v) => {
					this.plugin.settings[key] = v;
					await this.plugin.saveSettings();
				})
			);
	}

	display(): void {
		const { containerEl } = this;
		containerEl.empty();
		const options = this.commandOptions();

		new Setting(containerEl)
			.setName("Swipe left action")
			.setDesc("Command to run on a two-finger swipe left.")
			.addDropdown((dd) =>
				dd
					.addOptions(options)
					.setValue(this.plugin.settings.leftCommandId)
					.onChange(async (v) => {
						this.plugin.settings.leftCommandId = v;
						await this.plugin.saveSettings();
					})
			);

		new Setting(containerEl)
			.setName("Swipe right action")
			.setDesc("Command to run on a two-finger swipe right.")
			.addDropdown((dd) =>
				dd
					.addOptions(options)
					.setValue(this.plugin.settings.rightCommandId)
					.onChange(async (v) => {
						this.plugin.settings.rightCommandId = v;
						await this.plugin.saveSettings();
					})
			);

		new Setting(containerEl)
			.setName("Invert direction")
			.setDesc("Turn on if left/right feel swapped.")
			.addToggle((t) =>
				t
					.setValue(this.plugin.settings.invert)
					.onChange(async (v) => {
						this.plugin.settings.invert = v;
						await this.plugin.saveSettings();
					})
			);

		this.addSliderWithInput(
			new Setting(containerEl)
				.setName("Swipe sensitivity")
				.setDesc(
					"How light a swipe needs to be to trigger. " +
					"Low (2) = fires on the slightest flick. " +
					"High (60) = requires a hard, deliberate swipe."
				),
			{
				min: 2,
				max: 60,
				step: 1,
				get: () => this.plugin.settings.minDeltaX,
				set: (v) => (this.plugin.settings.minDeltaX = v),
			}
		);

		this.addSliderWithInput(
			new Setting(containerEl)
				.setName("Horizontal dominance")
				.setDesc(
					"How purely horizontal your swipe must be. " +
					"Low (1.0) = diagonal swipes count. " +
					"High (4.0) = only nearly straight left/right swipes count."
				),
			{
				min: 1,
				max: 4,
				step: 0.1,
				get: () => this.plugin.settings.dominanceRatio,
				set: (v) => (this.plugin.settings.dominanceRatio = v),
			}
		);

		new Setting(containerEl).setName("Where swipes are ignored").setHeading();

		this.addToggle(
			"Ignore swipes in pop-ups",
			"Modals such as settings and the command palette, menus, suggestion lists and hover popovers.",
			"ignoreInPopups"
		);
		this.addToggle(
			"Ignore swipes in Bases views",
			"Bases tables and cards, including Bases embedded in a note.",
			"ignoreInBases"
		);
		this.addToggle(
			"Ignore swipes in areas that scroll sideways",
			"Anything that can scroll left and right under the pointer, such as wide tables and code blocks.",
			"ignoreInScrollableAreas"
		);
		this.addToggle(
			"Only in the main editor area",
			"Ignore swipes in the left and right sidebars.",
			"onlyInMainArea"
		);

		new Setting(containerEl)
			.setName("Extra selectors to ignore")
			.setDesc("CSS selectors, separated by commas. A swipe that starts inside a match is ignored. For example .canvas-wrapper")
			.addText((t) =>
				t
					.setPlaceholder(".canvas-wrapper")
					.setValue(this.plugin.settings.extraIgnoreSelectors)
					.onChange(async (v) => {
						this.plugin.settings.extraIgnoreSelectors = v;
						await this.plugin.saveSettings();
					})
			);

		this.addSliderWithInput(
			new Setting(containerEl)
				.setName("Gesture gap (ms)")
				.setDesc(
					"A pause in scrolling longer than this starts a new gesture. " +
					"Each gesture runs a command at most once, so the momentum after a swipe can't run it again."
				),
			{
				min: 50,
				max: 1000,
				step: 10,
				get: () => this.plugin.settings.gestureGapMs,
				set: (v) => (this.plugin.settings.gestureGapMs = v),
			}
		);
	}
}
