const DEFAULT_VOID_TAGS = ['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr'];

export class VoidTag {
	/** @type {boolean} */
	addClosingSlash;

	/** @type {Set<string>} */
	_voidTags;

	/**
	 * @param {boolean} [addClosingSlash]
	 * @param {string[]} [tags]
	 */
	constructor(addClosingSlash, tags) {
		this.addClosingSlash = !!addClosingSlash;
		const list = Array.isArray(tags) ? tags : DEFAULT_VOID_TAGS;
		this._voidTags = new Set(list.map((tag) => tag.toLowerCase()));
	}

	/**
	 * @param {string} tag
	 * @param {string} attrs
	 * @param {string} innerHTML
	 */
	formatNode(tag, attrs, innerHTML) {
		const closingSpace = this.addClosingSlash && attrs && !attrs.endsWith(' ') ? ' ' : '';
		const closingSlash = this.addClosingSlash ? `${closingSpace}/` : '';
		return this.isVoidElement(tag) ? `<${tag}${attrs}${closingSlash}>` : `<${tag}${attrs}>${innerHTML}</${tag}>`;
	}

	/** @param {string} tag */
	isVoidElement(tag) {
		return this._voidTags.has(tag.toLowerCase());
	}
}
