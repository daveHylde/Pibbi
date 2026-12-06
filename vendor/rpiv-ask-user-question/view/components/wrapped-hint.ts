import { type Component, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";

const HINT_SEPARATOR = " · ";

/**
 * Pibbi fork: the key-hint row never clips. Parts of a `·`-joined hint are packed into as
 * many rows as the width needs, breaking only between parts, so every key stays readable
 * on a narrow card. `DialogView` measures footers by rendering them, so the extra rows are
 * height-safe. A single part wider than the row is clipped with `…`.
 */
export class WrappedHint implements Component {
	private readonly text: string;
	private readonly style: (s: string) => string;
	private readonly paddingLeft: number;

	constructor(text: string, style: (s: string) => string, paddingLeft: number) {
		this.text = text;
		this.style = style;
		this.paddingLeft = paddingLeft;
	}

	render(width: number): string[] {
		const pad = " ".repeat(this.paddingLeft);
		const avail = Math.max(1, width - this.paddingLeft);
		const rows: string[] = [];
		let row = "";
		for (const part of this.text.split(HINT_SEPARATOR)) {
			const joined = row === "" ? part : `${row}${HINT_SEPARATOR}${part}`;
			if (row !== "" && visibleWidth(joined) > avail) {
				rows.push(row);
				row = part;
			} else {
				row = joined;
			}
		}
		rows.push(row);
		return rows.map((r) => pad + this.style(truncateToWidth(r, avail, "…", false)));
	}

	invalidate(): void {}

	handleInput(_data: string): void {}
}
