/** The sizes of heavy jobs (GLOSSARY.md), smallest first: what a job of each may use. */
export const SIZES = {
	S: { cores: 2, memoryGb: 2 },
	M: { cores: 4, memoryGb: 4 },
	L: { cores: 8, memoryGb: 8 },
	XL: { cores: 12, memoryGb: 16 },
	XXL: { cores: 16, memoryGb: 32 },
} as const;

export type Size = keyof typeof SIZES;
