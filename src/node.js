import { decodeHTML, encode } from 'entities';

/** @import { HTMLElement } from './html' */

export const NodeType = /** @type {const} */ ({
	ELEMENT_NODE: 1,
	TEXT_NODE: 3,
	COMMENT_NODE: 8,
});

/**
 * script and style hold raw text, which the DOM never entity-decodes
 * @param {string | null} [tagName]
 */
export function isRawTextTag(tagName) {
	return /^(script|style)$/i.test(tagName ?? '');
}

/**
 * Node Class as base class for TextNode and HTMLElement.
 */
export class Node {
	/** @type {Node[]} */
	childNodes = [];

	/** @type {[number, number]} */
	range;

	/** @type {HTMLElement | null} */
	parentNode;

	/**
	 * @param {HTMLElement | null} [parentNode]
	 * @param {[number, number]} [range]
	 */
	constructor(parentNode = null, range) {
		this.parentNode = parentNode;
		// not enumerable, so that comparing or logging nodes does not include the ranges
		Object.defineProperty(this, 'range', { enumerable: false, writable: true, configurable: true });
		this.range = range ?? [-1, -1];
	}

	/** Remove current node */
	remove() {
		if (this.parentNode) {
			const children = this.parentNode.childNodes;
			this.parentNode.childNodes = children.filter((child) => {
				return this !== child;
			});
			this.parentNode = null;
		}
		return this;
	}

	get innerText() {
		return this.rawText;
	}

	get textContent() {
		return decodeHTML(this.rawText ?? '');
	}

	/** @param {string} val */
	set textContent(val) {
		this.rawText = encode(val);
	}
}

export class CommentNode extends Node {
	/** @type {string} */
	rawTagName;

	nodeType = NodeType.COMMENT_NODE;

	/**
	 * @param {string} rawText
	 * @param {HTMLElement | null} [parentNode]
	 * @param {[number, number]} [range]
	 * @param {string} [rawTagName]
	 */
	constructor(rawText, parentNode = null, range, rawTagName = '!--') {
		super(parentNode, range);
		this.rawText = rawText;
		this.rawTagName = rawTagName;
	}

	clone() {
		return new CommentNode(this.rawText, null, undefined, this.rawTagName);
	}

	get text() {
		return this.rawText;
	}

	toString() {
		return `<!--${this.rawText}-->`;
	}
}

/** TextNode to contain a text element in DOM tree. */
export class TextNode extends Node {
	nodeType = NodeType.TEXT_NODE;

	rawTagName = '';

	/** @type {string} */
	_rawText;

	/** @type {string | undefined} */
	_trimmedRawText;

	/** @type {string | undefined} */
	_trimmedText;

	/**
	 * @param {string} rawText
	 * @param {HTMLElement | null} [parentNode]
	 * @param {[number, number]} [range]
	 */
	constructor(rawText, parentNode = null, range) {
		super(parentNode, range);
		this._rawText = rawText;
	}

	clone() {
		return new TextNode(this._rawText, null);
	}

	get rawText() {
		return this._rawText;
	}

	/** @param {string} text */
	set rawText(text) {
		this._rawText = text;
		this._trimmedRawText = void 0;
		this._trimmedText = void 0;
	}

	/** Returns raw text with all whitespace trimmed except single leading/trailing non-breaking space */
	get trimmedRawText() {
		if (this._trimmedRawText !== undefined) return this._trimmedRawText;
		this._trimmedRawText = trimText(this.rawText);
		return this._trimmedRawText;
	}

	/** Returns text with all whitespace trimmed except single leading/trailing non-breaking space */
	get trimmedText() {
		if (this._trimmedText !== undefined) return this._trimmedText;
		this._trimmedText = trimText(this.text);
		return this._trimmedText;
	}

	get text() {
		// the text of a script or style element is raw, never entity-decoded
		if (isRawTextTag(this.parentNode?.rawTagName)) {
			return this.rawText;
		}
		return decodeHTML(this.rawText);
	}

	get textContent() {
		return this.text;
	}

	/** @param {string} val */
	set textContent(val) {
		this.rawText = isRawTextTag(this.parentNode?.rawTagName) ? val : encode(val);
	}

	get isWhitespace() {
		return /^(\s|&nbsp;)*$/.test(this.rawText);
	}

	toString() {
		return this.rawText;
	}
}

/**
 * Trim whitespace except single leading/trailing non-breaking space
 * @param {string} text
 */
function trimText(text) {
	const startPos = text.search(/\S/);
	if (startPos === -1) return text;
	const endPos = text.search(/\S\s*$/);

	const hasLeadingSpace = startPos > 0 && /[^\S\r\n]/.test(text[startPos - 1]);
	const hasTrailingSpace = endPos < text.length - 1 && /[^\S\r\n]/.test(text[endPos + 1]);

	return (hasLeadingSpace ? ' ' : '') + text.slice(startPos, endPos + 1) + (hasTrailingSpace ? ' ' : '');
}
