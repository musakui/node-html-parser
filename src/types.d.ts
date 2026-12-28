export interface Options {
	lowerCaseTagName?: boolean;
	comment?: boolean;
	/** @see PR #215 for explanation */
	fixNestedATags?: boolean;
	parseNoneClosedTags?: boolean;
	/** When true, preserves invalid HTML nesting instead of auto-closing tags */
	preserveTagNesting?: boolean;
	blockTextElements: {
		[tag: string]: boolean;
	};
	voidTag?: {
		/** default: ['area','base','br','col','embed','hr','img','input','link','meta','param','source','track','wbr'] */
		tags?: string[];
		/** add a final slash: <br/> */
		closingSlash?: boolean;
	};
	closeAllByClosing?: boolean;
}

export type NodeType = 1 | 3 | 8;

// Node is the base of HTMLElement, TextNode and CommentNode, which each set these
declare module './node.js' {
	interface Node {
		nodeType: NodeType;
		rawTagName: string;
		get rawText(): string;
		set rawText(val: string);
		get text(): string;
	}
}
