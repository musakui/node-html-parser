import { _compileUnsafe, compile, is, prepareContext, selectAll } from 'css-select';
import { decodeHTML, decodeHTMLAttribute, encode } from 'entities';

import * as Matcher from './matcher.js';
import { VoidTag } from './void-tag.js';
import { CommentNode, isRawTextTag, Node, NodeType, TextNode } from './node.js';

/**
 * @import { Options } from './types'
 * @typedef {{ id?: string, class?: string }} KeyAttributes
 * @typedef {Record<string, string>} Attributes
 * @typedef {Record<string, string | null>} RawAttributes
 * @typedef {'beforebegin' | 'afterbegin' | 'beforeend' | 'afterend'} InsertPosition
 * @typedef {Node | string} NodeInsertable
 */

/** @param {string} val */
function decode(val) {
	return decodeHTML(val);
}

// script and style hold raw text, which the DOM never entity-decodes
/** @param {HTMLElement} el */
function isRawTextElement(el) {
	return isRawTextTag(el.rawTagName);
}

/** @param {HTMLElement} el */
function textOf(el) {
	if (isRawTextElement(el)) {
		return el.rawText;
	}
	if (/^br$/i.test(el.rawTagName)) {
		return '\n';
	}
	let text = '';
	let raw = '';
	for (const child of el.childNodes) {
		if (child instanceof HTMLElement) {
			text += decode(raw) + textOf(child);
			raw = '';
		} else if (child.nodeType === NodeType.COMMENT_NODE) {
			// Like the DOM, comments are not part of the text content.
			text += decode(raw);
			raw = '';
		} else {
			raw += child.rawText;
		}
	}
	return text + decode(raw);
}

/**
 * css-select 7 changed how some pseudo-classes match. These overrides keep the
 * css-select 5 behavior, so the upgrade does not change query results:
 * - :empty - css-select 7 also matches elements that contain only whitespace text.
 * - :enabled - css-select 7 only matches form elements.
 */
const pseudos = {
	/** @param {HTMLElement} elem */
	empty(elem) {
		return !Matcher.getChildren(elem).some((child) => Matcher.isTag(child) || Matcher.getText(child) !== '');
	},
	enabled: ':not(:disabled)',
};

/** @satisfies {import('css-select').Options<Node, HTMLElement>} */
const selectOptions = { xmlMode: true, adapter: Matcher, pseudos };

/**
 * Attribute values follow the HTML attribute rules: a legacy entity without its `;`
 * (`&copy`, `&not`) is kept as-is when an alphanumeric character or `=` follows it,
 * e.g. in `href="?a=1&copy=2"`.
 * @param {string} val
 */
function decodeAttribute(val) {
	return decodeHTMLAttribute(val);
}

// https://developer.mozilla.org/en-US/docs/Web/HTML/Block-level_elements
const Htags = ['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hgroup'];
const Dtags = ['details', 'dialog', 'dd', 'div', 'dt'];
const Ftags = ['fieldset', 'figcaption', 'figure', 'footer', 'form'];
const tableTags = ['table', 'td', 'tr'];
const htmlTags = ['address', 'article', 'aside', 'blockquote', 'br', 'hr', 'li', 'main', 'nav', 'ol', 'p', 'pre', 'section', 'ul'];
const kBlockElements = new Set([...Htags, ...Dtags, ...Ftags, ...tableTags, ...htmlTags].flatMap((tag) => [tag, tag.toUpperCase()]));

class DOMTokenList {
	/** @type {Set<string>} */
	_set;

	/** @type {(t: DOMTokenList) => void} */
	_afterUpdate;

	/** @param {string} c */
	_validate(c) {
		if (c === '') {
			throw new Error('DOMException in DOMTokenList.add: The token provided must not be empty.');
		}
		if (/[\t\n\f\r ]/.test(c)) {
			throw new Error(
				`DOMException in DOMTokenList.add: The token '${c}' contains HTML space characters, which are not valid in tokens.`
			);
		}
	}

	/**
	 * @param {string[]} [valuesInit]
	 * @param {(t: DOMTokenList) => void} [afterUpdate]
	 */
	constructor(valuesInit = [], afterUpdate = () => null) {
		this._set = new Set(valuesInit);
		this._afterUpdate = afterUpdate;
	}

	/** @param {...string} tokens */
	add(...tokens) {
		// Validate every token first so an invalid one leaves the list unchanged
		tokens.forEach((c) => this._validate(c));
		tokens.forEach((c) => this._set.add(c));
		this._afterUpdate(this);
	}
	/**
	 * Replace c1 with c2, keeping its position. Adds c2 if c1 is not in the list.
	 * @param {string} c1
	 * @param {string} c2
	 */
	replace(c1, c2) {
		this._validate(c2);
		if (this._set.has(c1) && c1 !== c2) {
			// Rebuild the same Set in order; a Set keeps the first occurrence if c2 is already present
			const values = Array.from(this._set);
			this._set.clear();
			for (const c of values) this._set.add(c === c1 ? c2 : c);
		} else {
			this._set.add(c2);
		}
		this._afterUpdate(this);
	}
	/** @param {...string} tokens */
	remove(...tokens) {
		let removed = false;
		for (const c of tokens) {
			if (this._set.delete(c)) removed = true;
		}
		if (removed) this._afterUpdate(this);
	}
	/**
	 * Toggle c, or only add it (force true) or only remove it (force false).
	 * Returns true if c is present afterwards.
	 * @param {string} c
	 * @param {boolean} [force]
	 */
	toggle(c, force) {
		this._validate(c);
		const has = this._set.has(c);
		const add = force === undefined ? !has : force;
		if (add !== has) {
			if (add) {
				this._set.add(c);
			} else {
				this._set.delete(c);
			}
			this._afterUpdate(this);
		}
		return add;
	}

	/** @param {string} c */
	contains(c) {
		return this._set.has(c);
	}

	get length() {
		return this._set.size;
	}

	values() {
		return this._set.values();
	}

	get value() {
		return Array.from(this._set.values());
	}

	toString() {
		return Array.from(this._set.values()).join(' ');
	}
	/**
	 * Replace the tokens without notifying the element
	 * @internal
	 * @param {string[]} values
	 */
	_reset(values) {
		this._set = new Set(values);
	}
}

/**
 * Class names are separated by ASCII whitespace only (DOM Standard, ordered set parser)
 * @param {string} value
 */
function splitClassNames(value) {
	return value.split(/[\t\n\f\r ]+/).filter(Boolean);
}

/**
 * HTMLElement, which contains a set of children.
 *
 * Note: this is a minimalist implementation, no complete tree
 *   structure provided (no parentNode, nextSibling,
 *   previousSibling etc).
 * @class HTMLElement
 * @extends {Node}
 */
export class HTMLElement extends Node {
	/** @type {Attributes | undefined} */
	_attrs;

	/** @type {RawAttributes | undefined} */
	_rawAttrs;

	/**
	 * Whitespace between the tag name and rawAttrs in the source
	 * @internal
	 */
	_rawAttrsSeparator = ' ';

	/** @type {Partial<Options>} */
	_parseOptions;

	/** @type {string} */
	_id;

	/** @type {string} */
	rawTagName;

	rawAttrs = '';

	/** @type {DOMTokenList} */
	classList;

	/** @type {VoidTag} */
	voidTag;

	/**
	 * Node Type declaration.
	 * @type {import('./types').NodeType}
	 */
	nodeType = NodeType.ELEMENT_NODE;

	/**
	 * Quote attribute values
	 * @param {string | null | undefined} attr attribute value
	 */
	quoteAttribute(attr) {
		if (attr == null) {
			return 'null';
		}

		// Attribute values are literal text: only the double quote needs
		// escaping (as &quot;). The previous JSON.stringify-based approach
		// doubled backslashes and then failed to undo runs of consecutive
		// backslashes, corrupting values such as "C:\\Users\\me".
		return `"${attr.replace(/"/g, '&quot;')}"`;
	}

	/**
	 * Creates an instance of HTMLElement.
	 * @param {string | null} tagName the root of a parsed document has no tag name
	 * @param {{ id?: string; class?: string }} keyAttrs	id and class attribute
	 * @param {string} [rawAttrs]	attributes in string
	 * @param {HTMLElement | null} [parentNode]
	 * @param {[number, number]} [range]
	 * @param {VoidTag} [voidTag]
	 * @param {Partial<Options>} [_parseOptions]
	 */
	constructor(tagName, keyAttrs, rawAttrs = '', parentNode = null, range, voidTag = new VoidTag(), _parseOptions = {}) {
		super(parentNode, range);
		this.rawTagName = /** @type {string} */ (tagName);
		this.rawAttrs = rawAttrs || '';
		this._id = keyAttrs.id || '';
		this.voidTag = voidTag;
		this._parseOptions = _parseOptions;
		this.classList = new DOMTokenList(
			keyAttrs.class ? splitClassNames(keyAttrs.class) : [],
			(classList) => this.setAttribute('class', classList.toString()) // eslint-disable-line @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call
		);
		if (keyAttrs.id) {
			if (!rawAttrs) {
				this.rawAttrs = `id="${keyAttrs.id}"`;
			}
		}
		if (keyAttrs.class) {
			if (!rawAttrs) {
				const cls = `class="${this.classList.toString()}"`;
				if (this.rawAttrs) {
					this.rawAttrs += ` ${cls}`;
				} else {
					this.rawAttrs = cls;
				}
			}
		}
	}

	/**
	 * Remove Child element from childNodes array
	 * @param {Node} node node to remove
	 */
	removeChild(node) {
		const children = this.childNodes;
		this.childNodes = children.filter((child) => child !== node);
		if (this.childNodes.length !== children.length && node.parentNode === this) {
			node.parentNode = null;
		}
		return this;
	}

	/**
	 * Exchanges given child with new child
	 * @param {Node} oldNode node to exchange
	 * @param {Node} newNode new node
	 */
	exchangeChild(oldNode, newNode) {
		if (oldNode === newNode || !this.childNodes.includes(oldNode)) {
			return this;
		}
		// Detach first: the new node may already be somewhere in the tree.
		newNode.remove();
		this.childNodes = this.childNodes.map((child) => {
			if (child === oldNode) {
				return newNode;
			}
			return child;
		});
		oldNode.parentNode = null;
		newNode.parentNode = this;
		return this;
	}
	get tagName() {
		return this.rawTagName ? this.rawTagName.toUpperCase() : this.rawTagName;
	}
	set tagName(newname) {
		this.rawTagName = newname.toLowerCase();
	}
	get localName() {
		return this.rawTagName.toLowerCase();
	}

	get isVoidElement() {
		return this.voidTag.isVoidElement(this.localName);
	}

	get id() {
		return this._id;
	}
	set id(newid) {
		this.setAttribute('id', newid);
	}

	/**
	 * Get escpaed (as-it) text value of current node and its children.
	 */
	get rawText() {
		// https://github.com/taoqf/node-html-parser/issues/249
		if (/^br$/i.test(this.rawTagName)) {
			return '\n';
		}
		return this.childNodes.reduce((pre, cur) => {
			return (pre += cur.rawText);
		}, '');
	}
	get textContent() {
		return textOf(this);
	}
	set textContent(val) {
		resetParent(this.childNodes, null);
		// As in the DOM, null and an empty string leave no text node
		const text = String(val ?? '');
		this.childNodes = text ? [new TextNode(isRawTextElement(this) ? text : encode(text), this)] : [];
	}
	/**
	 * Get unescaped text value of current node and its children.
	 */
	get text() {
		return textOf(this);
	}
	/**
	 * Get structured Text (with '\n' etc.)
	 */
	get structuredText() {
		/** @type {string[] & { prependWhitespace?: boolean }} */
		let currentBlock = [];
		const blocks = [currentBlock];
		/** @param {Node} node */
		function dfs(node) {
			if (node.nodeType === NodeType.ELEMENT_NODE) {
				if (kBlockElements.has(node.rawTagName)) {
					if (currentBlock.length > 0) {
						blocks.push((currentBlock = []));
					}
					node.childNodes.forEach(dfs);
					if (currentBlock.length > 0) {
						blocks.push((currentBlock = []));
					}
				} else {
					node.childNodes.forEach(dfs);
				}
			} else if (node.nodeType === NodeType.TEXT_NODE) {
				const textNode = /** @type {TextNode} */ (node);
				if (textNode.isWhitespace) {
					// Whitespace node, postponed output (only meaningful between
					// two pieces of text on the same line, never at the start of a block)
					if (currentBlock.length > 0) {
						currentBlock.prependWhitespace = true;
					}
				} else {
					let text = textNode.trimmedText;
					if (currentBlock.prependWhitespace) {
						text = ` ${text}`;
						currentBlock.prependWhitespace = false;
					}
					currentBlock.push(text);
				}
			}
		}
		dfs(this);
		return blocks
			.map((block) => {
				return block
					.join('')
					.replace(/\s{2,}/g, ' ')
					.trim(); // Normalize each line's whitespace and trim it
			})
			.join('\n')
			.replace(/\s+$/, ''); // trimRight;
	}

	toString() {
		return this.serialize([this]);
	}

	get innerHTML() {
		return this.serialize(this.childNodes);
	}

	/**
	 * Iterative, so that deeply nested trees do not overflow the call stack
	 * @param {Node[]} nodes
	 */
	serialize(nodes) {
		/** @type {string[]} */
		const out = [];
		/** @type {NodeInsertable[]} */
		const stack = nodes.toReversed();
		while (stack.length > 0) {
			const item = stack.pop();
			if (typeof item === 'string') {
				out.push(item);
			} else if (item instanceof HTMLElement) {
				const tag = item.rawTagName;
				if (tag) {
					const rawAttrs = item.rawAttrs;
					const attrs = rawAttrs ? `${item._rawAttrsSeparator}${rawAttrs}` : '';
					if (item.voidTag.isVoidElement(tag)) {
						out.push(item.voidTag.formatNode(tag, attrs, ''));
						continue;
					}
					out.push(`<${tag}${attrs}>`);
					stack.push(`</${tag}>`);
				}
				for (let i = item.childNodes.length - 1; i >= 0; i--) {
					stack.push(item.childNodes[i]);
				}
			} else if (item) {
				out.push(item.toString());
			}
		}
		return out.join('');
	}

	set innerHTML(content) {
		const r = parseContent(this, content, this._parseOptions);
		const nodes = r.childNodes.length ? r.childNodes : [new TextNode(content, this)];
		resetParent(nodes, this);
		resetParent(this.childNodes, null);
		this.childNodes = nodes;
	}

	/**
	 * @param {string | Node | Node[]} content
	 * @param {Partial<Options>} [options]
	 */
	set_content(content, options = {}) {
		if (content instanceof Node) {
			content = [content];
			detach(content);
		} else if (typeof content == 'string') {
			options = { ...this._parseOptions, ...options };
			const r = parseContent(this, content, options);
			content = r.childNodes.length ? r.childNodes : [new TextNode(r.innerHTML, this)];
		} else {
			detach(content);
		}
		resetParent(this.childNodes, null);
		resetParent(content, this);
		this.childNodes = content;
		return this;
	}

	/** @param {...(string | Node)} nodes */
	replaceWith(...nodes) {
		const parent = this.parentNode;
		if (!parent) return this;
		const content = nodes
			.map((node) => {
				if (node instanceof Node) {
					return [node];
				} else if (typeof node == 'string') {
					const r = parse(node, this._parseOptions);
					return r.childNodes.length ? r.childNodes : [new TextNode(node, this)];
				}
				return [];
			})
			.flat();
		// Detach first: the new nodes may already be somewhere in the tree.
		detach(nodes.filter(/** @returns {node is Node} */ (node) => node instanceof Node && node !== this));
		const idx = parent.childNodes.indexOf(this);
		resetParent([this], null);
		parent.childNodes = [...parent.childNodes.slice(0, idx), ...resetParent(content, parent), ...parent.childNodes.slice(idx + 1)];
		return this;
	}

	get outerHTML() {
		return this.toString();
	}

	/**
	 * Trim element from right (in block) after seeing pattern in a TextNode.
	 * @param  {RegExp} pattern pattern to find
	 */
	trimRight(pattern) {
		for (let i = 0; i < this.childNodes.length; i++) {
			const childNode = this.childNodes[i];
			if (childNode instanceof HTMLElement) {
				childNode.trimRight(pattern);
			} else {
				const index = childNode.rawText?.search(pattern) ?? -1;
				if (index > -1) {
					childNode.rawText = childNode.rawText?.slice(0, index);
					// trim all following nodes.
					this.childNodes.length = i + 1;
				}
			}
		}
		return this;
	}
	/**
	 * Get DOM structure
	 */
	get structure() {
		/** @type {string[]} */
		const res = [];
		let indention = 0;
		/** @param {string} str */
		function write(str) {
			res.push('  '.repeat(indention) + str);
		}
		/** @param {HTMLElement} node */
		function dfs(node) {
			const idStr = node._id ? `#${node._id}` : '';
			const classStr = node.classList.length ? `.${node.classList.value.join('.')}` : '';
			write(`${node.rawTagName}${idStr}${classStr}`);
			indention++;
			node.childNodes.forEach((childNode) => {
				if (childNode instanceof HTMLElement) {
					dfs(childNode);
				} else if (childNode instanceof TextNode) {
					if (!childNode.isWhitespace) {
						write('#text');
					}
				}
			});
			indention--;
		}
		dfs(this);
		return res.join('\n');
	}

	/**
	 * Remove whitespaces in this sub tree.
	 */
	removeWhitespace() {
		let o = 0;
		this.childNodes.forEach((node) => {
			if (node instanceof TextNode) {
				if (node.isWhitespace) {
					return;
				}
				node.rawText = node.trimmedRawText;
			} else if (node instanceof HTMLElement) {
				node.removeWhitespace();
			}
			this.childNodes[o++] = node;
		});
		this.childNodes.length = o;

		// remove whitespace between attributes
		this.rawAttrs = this._buildRawAttrs(this.rawAttributes);
		this._rawAttrsSeparator = ' ';
		this._rawAttrs = undefined;
		return this;
	}

	/**
	 * Query CSS selector to find matching nodes.
	 * @param  {string}         selector Simplified CSS selector
	 */
	querySelectorAll(selector) {
		return selectAll(selector, this, selectOptions);
	}

	/**
	 * Query CSS Selector to find matching node.
	 * @param  {string}         selector Simplified CSS selector
	 */
	querySelector(selector) {
		// css-select 7 only visits element nodes. findOne visits every
		// node, so querySelector('!--') still finds comment nodes, as it did
		// with css-select 5. _compileUnsafe is used because compile() would
		// add an isTag() check that rejects comment nodes.
		const self = /** @type {Node} */ (this);
		const query = _compileUnsafe(selector, selectOptions, self);
		const elems = prepareContext(self, Matcher, query.shouldTestNextSiblings);
		// the query is typed for elements, but findOne passes it every node, comments too
		const test = /** @type {(node: Node) => boolean} */ (/** @type {unknown} */ (query));
		return /** @type {HTMLElement | null} */ (findOne(test, elems));
	}

	/**
	 * Tests whether the node matches a given CSS selector.
	 * @param  {string}   selector Simplified CSS selector
	 */
	matches(selector) {
		return is(this, selector, selectOptions);
	}

	/**
	 * find elements by their tagName
	 * @param {string} tagName the tagName of the elements to select
	 */
	getElementsByTagName(tagName) {
		const upperCasedTagName = tagName.toUpperCase();
		/** @type {HTMLElement[]} */
		const re = [];
		/** @type {number[]} */
		const stack = [];

		/** @type {HTMLElement} */
		let currentNodeReference = this;
		/** @type {number | undefined} */
		let index = 0;

		// index turns to undefined once the stack is empty and the first condition occurs
		// which happens once all relevant children are searched through
		while (index !== undefined) {
			/** @type {Node | undefined} */
			let child;
			// make it work with sparse arrays
			do {
				child = currentNodeReference.childNodes[index++];
			} while (index < currentNodeReference.childNodes.length && child === undefined);

			// if the child does not exist we move on with the last provided index (which belongs to the parentNode)
			if (child === undefined) {
				// the parent is only missing once the root is done, when the stack is empty and index becomes undefined
				currentNodeReference = /** @type {HTMLElement} */ (currentNodeReference.parentNode);
				index = stack.pop();

				continue;
			}

			if (child instanceof HTMLElement) {
				// https://developer.mozilla.org/en-US/docs/Web/API/Element/getElementsByTagName#syntax
				if (tagName === '*' || child.tagName === upperCasedTagName) re.push(child);

				// if children are existing push the current status to the stack and keep searching for elements in the level below
				if (child.childNodes.length > 0) {
					stack.push(index);
					currentNodeReference = child;
					index = 0;
				}
			}
		}

		return re;
	}

	/**
	 * find element by it's id
	 * @param {string} id the id of the element to select
	 */
	getElementById(id) {
		/** @type {number[]} */
		const stack = [];

		/** @type {HTMLElement} */
		let currentNodeReference = this;
		/** @type {number | undefined} */
		let index = 0;

		// index turns to undefined once the stack is empty and the first condition occurs
		// which happens once all relevant children are searched through
		while (index !== undefined) {
			/** @type {Node | undefined} */
			let child;
			// make it work with sparse arrays
			do {
				child = currentNodeReference.childNodes[index++];
			} while (index < currentNodeReference.childNodes.length && child === undefined);

			// if the child does not exist we move on with the last provided index (which belongs to the parentNode)
			if (child === undefined) {
				// the parent is only missing once the root is done, when the stack is empty and index becomes undefined
				currentNodeReference = /** @type {HTMLElement} */ (currentNodeReference.parentNode);
				index = stack.pop();

				continue;
			}

			if (child instanceof HTMLElement) {
				if (id && child._id === id) {
					return child;
				}

				// if children are existing push the current status to the stack and keep searching for elements in the level below
				if (child.childNodes.length > 0) {
					stack.push(index);
					currentNodeReference = child;
					index = 0;
				}
			}
		}

		return null;
	}

	/**
	 * traverses the Element and its parents (heading toward the document root) until it finds a node that matches the provided selector string. Will return itself or the matching ancestor. If no such element exists, it returns null.
	 * @param {string} selector a DOMString containing a selector list
	 */
	closest(selector) {
		// Compiled once and tested against the real tree, so siblings and children count as in matches().
		// Passing this element makes it `:scope`; without relativeSelector: false, that would limit every selector to its descendants.
		const query = compile(selector, { ...selectOptions, relativeSelector: false }, /** @type {Node} */ (this));
		/** @type {HTMLElement | null} */
		let el = this;
		while (el) {
			// The root of a parsed document has no tag name and is never a match, even inside another tree
			if (el.rawTagName && query(el)) return el;
			el = el.parentNode;
		}
		return null;
	}

	/**
	 * Append a child node to childNodes
	 * @template {Node} T
	 * @param  {T} node node to append
	 */
	appendChild(node) {
		this.append(node);
		return node;
	}

	/**
	 * Get attributes
	 * @access private
	 */
	get attrs() {
		if (this._attrs) {
			return this._attrs;
		}
		this._attrs = {};
		const attrs = this.rawAttributes;
		for (const key in attrs) {
			const val = attrs[key] || '';
			this._attrs[key.toLowerCase()] = decodeAttribute(val);
		}
		return this._attrs;
	}

	get attributes() {
		/** @type {Attributes} */
		const ret_attrs = {};
		const attrs = this.rawAttributes;
		for (const key in attrs) {
			const val = attrs[key] || '';
			ret_attrs[key] = decodeAttribute(val);
		}
		return ret_attrs;
	}

	/**
	 * Get escaped (as-is) attributes
	 */
	get rawAttributes() {
		if (this._rawAttrs) {
			return this._rawAttrs;
		}
		/** @type {RawAttributes} */
		const attrs = {};
		if (this.rawAttrs) {
			// Names and unquoted values end at ASCII whitespace; a name also ends at `/`, `>` or `=` and may be a lone `=` (WHATWG HTML 13.2.5.32-38)
			// Names already read, with ASCII letters in lower case
			/** @type {Set<string>} */
			const names = new Set();
			for (const match of this.rawAttrs.matchAll(kAttributePattern)) {
				const key = match[1];
				// Reject `__proto__` to prevent prototype pollution (issue #129)
				if (key === '__proto__') continue;
				// The first attribute with a name wins, even with an empty value or none; names compare
				// with ASCII letters in lower case (WHATWG HTML 13.2.5.33)
				const name = /[A-Z]/.test(key) ? key.replace(/[A-Z]+/g, (c) => c.toLowerCase()) : key;
				if (names.has(name)) continue;
				names.add(name);
				let val = match[2] || null;
				if (val && (val[0] === `'` || val[0] === `"`)) val = val.slice(1, val.length - 1);
				attrs[key] = val;
			}
		}
		this._rawAttrs = attrs;
		return attrs;
	}

	/** @param {RawAttributes} attrs */
	_buildRawAttrs(attrs) {
		return Object.keys(attrs)
			.map((name) => {
				const val = this.quoteAttribute(attrs[name]);
				if (val === 'null' || val === '""') return name;
				return `${name}=${val}`;
			})
			.join(' ');
	}

	/** @param {string} key */
	removeAttribute(key) {
		const k2 = key.toLowerCase();
		const attrs = this.rawAttributes;
		for (const k of Object.keys(attrs)) {
			if (k.toLowerCase() === k2) {
				delete attrs[k];
			}
		}
		// Update this.attribute
		if (this._attrs) {
			delete this._attrs[k2];
		}
		// Update rawString
		this._rawAttrsSeparator = ' ';
		this.rawAttrs = this._buildRawAttrs(attrs);
		// Update this._id
		if (k2 === 'id') {
			this._id = '';
		}
		if (k2 === 'class') {
			this.syncClassList();
		}
		return this;
	}

	/**
	 * Rebuild classList from the current class attribute
	 */
	syncClassList() {
		const attrs = this.rawAttributes;
		const key = Object.keys(attrs).find((k) => k.toLowerCase() === 'class');
		const value = key ? decodeAttribute(attrs[key] || '') : '';
		this.classList._reset(splitClassNames(value));
	}

	/** @param {string} key */
	hasAttribute(key) {
		return Object.hasOwn(this.attrs, key.toLowerCase());
	}

	/**
	 * Get an attribute
	 * @param {string} key
	 */
	getAttribute(key) {
		const k = key.toLowerCase();
		return Object.hasOwn(this.attrs, k) ? this.attrs[k] : undefined;
	}

	/**
	 * Set an attribute value to the HTMLElement
	 * @param {string} key The attribute name
	 * @param {string} value The value to set, or null / undefined to remove an attribute
	 */
	setAttribute(key, value) {
		if (arguments.length < 2) {
			throw new Error("Failed to execute 'setAttribute' on 'Element'");
		}
		const k2 = key.toLowerCase();
		const attrs = this.rawAttributes;
		for (const k in attrs) {
			if (k.toLowerCase() === k2) {
				key = k;
				break;
			}
		}
		const str = String(value);
		attrs[key] = str;
		// update this.attrs
		if (this._attrs) {
			this._attrs[k2] = decodeAttribute(str);
		}
		// Update rawString
		this._rawAttrsSeparator = ' ';
		this.rawAttrs = this._buildRawAttrs(attrs);
		// Update this._id
		if (k2 === 'id') {
			this._id = this.getAttribute('id') || '';
		}
		if (k2 === 'class') {
			this.syncClassList();
		}
		return this;
	}

	/**
	 * Replace all the attributes of the HTMLElement by the provided attributes
	 * @param {Attributes} attributes the new attribute set
	 */
	setAttributes(attributes) {
		// Invalidate current this.attributes
		if (this._attrs) {
			delete this._attrs;
		}
		// Invalidate current this.rawAttributes
		if (this._rawAttrs) {
			delete this._rawAttrs;
		}
		// Update rawString
		this._rawAttrsSeparator = ' ';
		this.rawAttrs = Object.keys(attributes)
			.map((name) => {
				const val = attributes[name];
				if (val === 'null' || val === '""') return name;
				return `${name}=${this.quoteAttribute(String(val))}`;
			})
			.join(' ');
		// Update this._id
		this._id = this.getAttribute('id') || '';
		this.syncClassList();
		return this;
	}

	/**
	 * @param {'beforebegin' | 'afterbegin' | 'beforeend' | 'afterend'} where
	 * @param {string} html
	 */
	insertAdjacentHTML(where, html) {
		if (arguments.length < 2) {
			throw new Error('2 arguments required');
		}
		const inside = where === 'afterbegin' || where === 'beforeend';
		const p = inside ? parseContent(this, html, this._parseOptions) : parse(html, this._parseOptions);
		if (where === 'afterend') {
			this.after(...p.childNodes);
		} else if (where === 'afterbegin') {
			this.prepend(...p.childNodes);
		} else if (where === 'beforeend') {
			this.append(...p.childNodes);
		} else if (where === 'beforebegin') {
			this.before(...p.childNodes);
		} else {
			throw new Error(`The value provided ('${where}') is not one of 'beforebegin', 'afterbegin', 'beforeend', or 'afterend'`);
		}
		return this;
	}

	/** Prepend nodes or strings to this node's children.
	 * @param {...(string | Node)} insertable
	 */
	prepend(...insertable) {
		const nodes = resolveInsertable(insertable);
		resetParent(nodes, this);
		this.childNodes.unshift(...nodes);
	}
	/** Append nodes or strings to this node's children.
	 * @param {...(string | Node)} insertable
	 */
	append(...insertable) {
		const nodes = resolveInsertable(insertable);
		resetParent(nodes, this);
		this.childNodes.push(...nodes);
	}
	/**
	 * Insert nodes or strings before this node.
	 * @param {...NodeInsertable} insertable
	 */
	before(...insertable) {
		insertBeside(this, insertable, 0);
	}
	/**
	 * Insert nodes or strings after this node.
	 * @param {...NodeInsertable} insertable
	 */
	after(...insertable) {
		insertBeside(this, insertable, 1);
	}

	get nextSibling() {
		const children = this.parentNode?.childNodes;
		const idx = children?.indexOf(this) ?? -1;
		return idx === -1 ? null : children?.[idx + 1] || null;
	}

	/** @returns {HTMLElement | null} */
	get nextElementSibling() {
		if (!this.parentNode) return null;
		const children = this.parentNode.childNodes;
		const idx = children.indexOf(this);
		if (idx === -1) return null;
		for (let i = idx + 1; i < children.length; i++) {
			const sibling = children[i];
			if (sibling instanceof HTMLElement) return sibling;
		}
		return null;
	}

	get previousSibling() {
		const children = this.parentNode?.childNodes;
		const idx = children?.indexOf(this) ?? -1;
		return idx === -1 ? null : children?.[idx - 1] || null;
	}

	/** @returns {HTMLElement | null} */
	get previousElementSibling() {
		if (!this.parentNode) return null;
		const children = this.parentNode.childNodes;
		let i = children.indexOf(this) - 1;
		while (i >= 0) {
			const sibling = children[i];
			if (sibling instanceof HTMLElement) return sibling;
			i--;
		}
		return null;
	}

	/** Get all childNodes of type {@link HTMLElement}. */
	get children() {
		const children = [];
		for (const childNode of this.childNodes) {
			if (childNode instanceof HTMLElement) {
				children.push(childNode);
			}
		}
		return children;
	}

	/**
	 * Get the first child node.
	 */
	get firstChild() {
		return this.childNodes.at(0);
	}
	/**
	 * Get the first child node of type {@link HTMLElement}.
	 */
	get firstElementChild() {
		return this.children.at(0);
	}

	/**
	 * Get the last child node.
	 */
	get lastChild() {
		return this.childNodes.at(-1);
	}
	/**
	 * Get the last child node of type HTMLElement, or undefined if none exists.
	 */
	get lastElementChild() {
		return this.children.at(-1);
	}

	get childElementCount() {
		return this.children.length;
	}

	get classNames() {
		return this.classList.toString();
	}

	/** Clone this Node */
	clone() {
		return parse(this.toString(), this._parseOptions).firstChild;
	}
}

// #xB7 | [#xC0-#xD6] | [#xD8-#xF6] | [#xF8-#x37D] | [#x37F-#x1FFF] | [#x200C-#x200D] | [#x203F-#x2040] | [#x2070-#x218F] | [#x2C00-#x2FEF] | [#x3001-#xD7FF] | [#xF900-#xFDCF] | [#xFDF0-#xFFFD] | [#x10000-#xEFFFF]
// https://html.spec.whatwg.org/multipage/custom-elements.html#valid-custom-element-name
const kMarkupPattern =
	/<!--(?:-?>|[\s\S]*?--!?>|[\s\S]*)|<(\/?)([a-zA-Z][-.:0-9_a-zA-Z@\xB7\xC0-\xD6\xD8-\xF6\u00F8-\u03A1\u03A3-\u03D9\u03DB-\u03EF\u03F7-\u03FF\u0400-\u04FF\u0500-\u052F\u1D00-\u1D2B\u1D6B-\u1D77\u1D79-\u1D9A\u1E00-\u1E9B\u1F00-\u1F15\u1F18-\u1F1D\u1F20-\u1F45\u1F48-\u1F4D\u1F50-\u1F57\u1F59\u1F5B\u1F5D\u1F5F-\u1F7D\u1F80-\u1FB4\u1FB6-\u1FBC\u1FBE\u1FC2-\u1FC4\u1FC6-\u1FCC\u1FD0-\u1FD3\u1FD6-\u1FDB\u1FE0-\u1FEC\u1FF2-\u1FF4\u1FF6-\u1FFC\u2126\u212A-\u212B\u2132\u214E\u2160-\u2188\u2C60-\u2C7F\uA722-\uA787\uA78B-\uA78E\uA790-\uA7AD\uA7B0-\uA7B7\uA7F7-\uA7FF\uAB30-\uAB5A\uAB5C-\uAB5F\uAB64-\uAB65\uFB00-\uFB06\uFB13-\uFB17\uFF21-\uFF3A\uFF41-\uFF5A\x37F-\u1FFF\u200C-\u200D\u203F-\u2040\u2070-\u218F\u2C00-\u2FEF\u3001-\uD7FF\uF900-\uFDCF\uFDF0-\uFFFD]*)((?:\s+[^>]*?(?:(?:'[^']*')|(?:"[^"]*"))?)*)\s*(\/?)>/gu;
const kMarkupPatternWithCDATA =
	/<!--(?:-?>|[\s\S]*?--!?>|[\s\S]*)|<!\[CDATA\[(?:[\s\S]*?\]\]>|[\s\S]*)|<(\/?)([a-zA-Z][-.:0-9_a-zA-Z@\xB7\xC0-\xD6\xD8-\xF6\u00F8-\u03A1\u03A3-\u03D9\u03DB-\u03EF\u03F7-\u03FF\u0400-\u04FF\u0500-\u052F\u1D00-\u1D2B\u1D6B-\u1D77\u1D79-\u1D9A\u1E00-\u1E9B\u1F00-\u1F15\u1F18-\u1F1D\u1F20-\u1F45\u1F48-\u1F4D\u1F50-\u1F57\u1F59\u1F5B\u1F5D\u1F5F-\u1F7D\u1F80-\u1FB4\u1FB6-\u1FBC\u1FBE\u1FC2-\u1FC4\u1FC6-\u1FCC\u1FD0-\u1FD3\u1FD6-\u1FDB\u1FE0-\u1FEC\u1FF2-\u1FF4\u1FF6-\u1FFC\u2126\u212A-\u212B\u2132\u214E\u2160-\u2188\u2C60-\u2C7F\uA722-\uA787\uA78B-\uA78E\uA790-\uA7AD\uA7B0-\uA7B7\uA7F7-\uA7FF\uAB30-\uAB5A\uAB5C-\uAB5F\uAB64-\uAB65\uFB00-\uFB06\uFB13-\uFB17\uFF21-\uFF3A\uFF41-\uFF5A\x37F-\u1FFF\u200C-\u200D\u203F-\u2040\u2070-\u218F\u2C00-\u2FEF\u3001-\uD7FF\uF900-\uFDCF\uFDF0-\uFFFD]*)((?:\s+[^>]*?(?:(?:'[^']*')|(?:"[^"]*"))?)*)\s*(\/?)>/gu;
// const kMarkupPattern = /<!--[\s\S]*?-->|<(\/?)([a-zA-Z][-.:0-9_a-zA-Z]*)((?:\s+[^>]*?(?:(?:'[^']*')|(?:"[^"]*"))?)*)\s*(\/?)>/g;
// Quick check before walking the attributes. kAttributePattern starts a name after whitespace, `/`, `>`
// or right after a quoted value, as in `a="x"class=y` and `/id=y` (WHATWG HTML 13.2.5.39 and 13.2.5.40)
const kIdOrClassPattern = /(?:^|[\s"'/>])(?:id|class)\s*=/i;
// Walks the attributes one by one, like rawAttributes, so `id=` inside another value is skipped
const kAttributePattern = /(=[^\t\n\f\r />=]*|[^\t\n\f\r />=]+)(?:[\t\n\f\r ]*=[\t\n\f\r ]*((?:'[^']*')|(?:"[^"]*")|[^\t\n\f\r ]*))?/g;

/**
 * True when the last attribute has an unquoted value, possibly empty, that runs to the end,
 * so a `/` right after it belongs to the value (WHATWG HTML 13.2.5.35 and 13.2.5.38).
 * Walks the attributes like rawAttributes, so names, values and whitespace follow the same rules.
 * @param {string} attributes
 */
function endsWithUnquotedValue(attributes) {
	/** @type {RegExpExecArray | null} */
	let last = null;
	for (let attMatch; (attMatch = kAttributePattern.exec(attributes)); ) last = attMatch;
	if (!last || last.index + last[0].length !== attributes.length) return false;
	const val = last[2];
	return val !== undefined && val[0] !== `'` && val[0] !== `"`;
}

// A p element's end tag may be omitted before these (HTML spec, "optional tags").
// table is left out: without a doctype (quirks mode) a table stays inside the p.
// li, dt and dd are not in that list, but their start tags close an open p too (HTML spec, "in body").
// So do center, dir, listing, plaintext, summary and xmp. xmp and plaintext still keep their content as text.
// prettier-ignore
const kClosesParagraph = {
	address: true, article: true, aside: true, blockquote: true, details: true, dialog: true, div: true, dl: true,
	fieldset: true, figcaption: true, figure: true, footer: true, form: true, h1: true, h2: true, h3: true, h4: true,
	h5: true, h6: true, header: true, hgroup: true, hr: true, main: true, menu: true, nav: true, ol: true, p: true,
	pre: true, search: true, section: true, ul: true, ADDRESS: true, ARTICLE: true, ASIDE: true, BLOCKQUOTE: true,
	DETAILS: true, DIALOG: true, DIV: true, DL: true, FIELDSET: true, FIGCAPTION: true, FIGURE: true, FOOTER: true,
	FORM: true, H1: true, H2: true, H3: true, H4: true, H5: true, H6: true, HEADER: true, HGROUP: true, HR: true,
	MAIN: true, MENU: true, NAV: true, OL: true, P: true, PRE: true, SEARCH: true, SECTION: true, UL: true,
	li: true, dt: true, dd: true, LI: true, DT: true, DD: true,
	center: true, dir: true, listing: true, plaintext: true, summary: true, xmp: true,
	CENTER: true, DIR: true, LISTING: true, PLAINTEXT: true, SUMMARY: true, XMP: true,
};
// A heading start tag ends an open heading of any level (HTML spec, "in body").
// prettier-ignore
const kClosesHeading = {
	h1: true, h2: true, h3: true, h4: true, h5: true, h6: true, H1: true, H2: true, H3: true, H4: true, H5: true, H6: true,
};
/** @type {Record<string, Record<string, boolean>>} */
const kElementsClosedByOpening = {
	li: { li: true, LI: true },
	LI: { li: true, LI: true },
	p: kClosesParagraph,
	P: kClosesParagraph,
	b: { div: true, DIV: true },
	B: { div: true, DIV: true },
	// A new row or section also ends any open cell in the preceding row.
	td: { td: true, th: true, tr: true, tbody: true, tfoot: true, TD: true, TH: true, TR: true, TBODY: true, TFOOT: true },
	TD: { td: true, th: true, tr: true, tbody: true, tfoot: true, TD: true, TH: true, TR: true, TBODY: true, TFOOT: true },
	th: { td: true, th: true, tr: true, tbody: true, tfoot: true, TD: true, TH: true, TR: true, TBODY: true, TFOOT: true },
	TH: { td: true, th: true, tr: true, tbody: true, tfoot: true, TD: true, TH: true, TR: true, TBODY: true, TFOOT: true },
	tr: { tr: true, tbody: true, tfoot: true, TR: true, TBODY: true, TFOOT: true },
	TR: { tr: true, tbody: true, tfoot: true, TR: true, TBODY: true, TFOOT: true },
	thead: { tbody: true, tfoot: true, TBODY: true, TFOOT: true },
	THEAD: { tbody: true, tfoot: true, TBODY: true, TFOOT: true },
	tbody: { tbody: true, tfoot: true, TBODY: true, TFOOT: true },
	TBODY: { tbody: true, tfoot: true, TBODY: true, TFOOT: true },
	h1: kClosesHeading,
	H1: kClosesHeading,
	h2: kClosesHeading,
	H2: kClosesHeading,
	h3: kClosesHeading,
	H3: kClosesHeading,
	h4: kClosesHeading,
	H4: kClosesHeading,
	h5: kClosesHeading,
	H5: kClosesHeading,
	h6: kClosesHeading,
	H6: kClosesHeading,
	dt: { dt: true, dd: true, DT: true, DD: true },
	DT: { dt: true, dd: true, DT: true, DD: true },
	dd: { dt: true, dd: true, DT: true, DD: true },
	DD: { dt: true, dd: true, DT: true, DD: true },
	option: { option: true, optgroup: true, OPTION: true, OPTGROUP: true },
	OPTION: { option: true, optgroup: true, OPTION: true, OPTGROUP: true },
	optgroup: { optgroup: true, OPTGROUP: true },
	OPTGROUP: { optgroup: true, OPTGROUP: true },
	rt: { rt: true, rp: true, RT: true, RP: true },
	RT: { rt: true, rp: true, RT: true, RP: true },
	rp: { rt: true, rp: true, RT: true, RP: true },
	RP: { rt: true, rp: true, RT: true, RP: true },
};
/** @type {Record<string, Record<string, boolean>>} */
const kElementsClosedByClosing = {
	li: { ul: true, ol: true, UL: true, OL: true },
	LI: { ul: true, ol: true, UL: true, OL: true },
	a: { div: true, DIV: true },
	A: { div: true, DIV: true },
	b: { div: true, DIV: true },
	B: { div: true, DIV: true },
	i: { div: true, DIV: true },
	I: { div: true, DIV: true },
	p: { div: true, DIV: true },
	P: { div: true, DIV: true },
	// Cells and rows may omit their end tags at the end of a table section.
	td: { tr: true, table: true, thead: true, tbody: true, tfoot: true, TR: true, TABLE: true, THEAD: true, TBODY: true, TFOOT: true },
	TD: { tr: true, table: true, thead: true, tbody: true, tfoot: true, TR: true, TABLE: true, THEAD: true, TBODY: true, TFOOT: true },
	th: { tr: true, table: true, thead: true, tbody: true, tfoot: true, TR: true, TABLE: true, THEAD: true, TBODY: true, TFOOT: true },
	TH: { tr: true, table: true, thead: true, tbody: true, tfoot: true, TR: true, TABLE: true, THEAD: true, TBODY: true, TFOOT: true },
	tr: { table: true, thead: true, tbody: true, tfoot: true, TABLE: true, THEAD: true, TBODY: true, TFOOT: true },
	TR: { table: true, thead: true, tbody: true, tfoot: true, TABLE: true, THEAD: true, TBODY: true, TFOOT: true },
	tbody: { table: true, TABLE: true },
	TBODY: { table: true, TABLE: true },
	tfoot: { table: true, TABLE: true },
	TFOOT: { table: true, TABLE: true },
	dt: { dl: true, body: true, html: true, DL: true, BODY: true, HTML: true },
	DT: { dl: true, body: true, html: true, DL: true, BODY: true, HTML: true },
	dd: { dl: true, body: true, html: true, DL: true, BODY: true, HTML: true },
	DD: { dl: true, body: true, html: true, DL: true, BODY: true, HTML: true },
	option: { select: true, optgroup: true, datalist: true, SELECT: true, OPTGROUP: true, DATALIST: true },
	OPTION: { select: true, optgroup: true, datalist: true, SELECT: true, OPTGROUP: true, DATALIST: true },
	optgroup: { select: true, SELECT: true },
	OPTGROUP: { select: true, SELECT: true },
	rt: { ruby: true, RUBY: true },
	RT: { ruby: true, RUBY: true },
	rp: { ruby: true, RUBY: true },
	RP: { ruby: true, RUBY: true },
};
/** @type {Record<string, Record<string, boolean>>} */
const kElementsClosedByClosingExcept = {
	p: { a: true, audio: true, del: true, ins: true, map: true, noscript: true, video: true },
};

const frameflag = 'documentfragmentcontainer';
const kDefaultBlockTextElements = /^(?:script|noscript|style|pre|textarea|title|iframe|xmp|noembed|noframes)$/i;
const kPlaintextElement = /^plaintext$/i;
const kWhitespace = /^\s$/;
const kElementsKeptAtEOF = new Set([
	'plaintext',
	'textarea',
	'title',
	'iframe',
	'xmp',
	'noembed',
	'noframes',
	'script',
	'style',
	'noscript',
	'template',
	'math',
	'svg',
	'frameset',
]);

/**
 * @param {string | null} openTag
 * @param {string} tagName
 */
function matchesTagName(openTag, tagName) {
	if (openTag === tagName) return true;
	if (!openTag || openTag.length !== tagName.length) return false;

	for (let i = 0; i < tagName.length; i++) {
		const open = openTag.charCodeAt(i);
		const close = tagName.charCodeAt(i);
		const lowerOpen = open | 32;
		if (open !== close && (lowerOpen !== (close | 32) || lowerOpen < 97 || lowerOpen > 122)) {
			return false;
		}
	}
	return true;
}

/**
 * @param {string} data
 * @param {string} tagName
 * @param {number} start
 */
function findBlockTextClose(data, tagName, start) {
	let closeIndex = data.indexOf('</', start);
	while (closeIndex !== -1) {
		let offset = 0;
		while (offset < tagName.length) {
			let charCode = data.charCodeAt(closeIndex + 2 + offset);
			if (charCode >= 0x41 && charCode <= 0x5a) charCode += 0x20;
			if (charCode !== tagName.charCodeAt(offset)) break;
			offset++;
		}
		const delimiter = data.charAt(closeIndex + 2 + tagName.length);
		if (offset === tagName.length && (delimiter === '/' || delimiter === '>' || kWhitespace.test(delimiter))) {
			return closeIndex;
		}
		closeIndex = data.indexOf('</', closeIndex + 2);
	}
	return -1;
}

/** @param {string} value */
function escapeRegExp(value) {
	return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Parses HTML and returns a root element
 * Parse a chuck of HTML source.
 * @param  {string} data      html
 * @param {Partial<Options>} [options]
 */
export function base_parse(data, options = {}) {
	const voidTag = new VoidTag(options?.voidTag?.closingSlash, options?.voidTag?.tags);
	const hasCDATA = data.includes('<![CDATA[');
	let markupPattern = hasCDATA ? kMarkupPatternWithCDATA : kMarkupPattern;
	const configuredBlockTextElements = options.blockTextElements;
	const kBlockTextElements = configuredBlockTextElements
		? new RegExp(`^(?:${Object.keys(configuredBlockTextElements).map(escapeRegExp).join('|')})$`, 'i')
		: kDefaultBlockTextElements;
	const kIgnoreElements = configuredBlockTextElements
		? new Set(
				Object.keys(configuredBlockTextElements)
					.filter((tag) => configuredBlockTextElements[tag])
					.map((tag) => tag.toLowerCase())
			)
		: undefined;

	/** @param {string} tag */
	function element_should_be_ignore(tag) {
		return !kIgnoreElements || kIgnoreElements.has(tag);
	}

	/** @param {string} tag */
	function is_block_text_element(tag) {
		return kBlockTextElements.test(tag);
	}

	/** @type {(startPos: number, endPos: number) => [number, number]} */
	const createRange = (startPos, endPos) => [startPos - frameFlagOffset, endPos - frameFlagOffset];
	const root = new HTMLElement(null, {}, '', null, [0, data.length], voidTag, options);

	let currentParent = root;
	const stack = [root];
	let lastTextPos = -1;
	let noNestedTagIndex = undefined;
	let match;

	// https://github.com/taoqf/node-html-parser/issues/38
	data = `<${frameflag}>${data}</${frameflag}>`;
	const { lowerCaseTagName, fixNestedATags } = options;

	const dataEndPos = data.length - (frameflag.length + 3);
	const frameFlagOffset = frameflag.length + 2;

	// An element without an end tag of its own ends at endPos: the start of the tag that closes it, or the end of the input
	/**
	 * @param {HTMLElement} el
	 * @param {number} endPos
	 */
	const setImpliedEnd = (el, endPos) => {
		el.range[1] = endPos - frameFlagOffset;
	};

	markupPattern.lastIndex = 0;
	while ((match = markupPattern.exec(data))) {
		// Note: Object destructuring here consistently tests as higher performance than array destructuring
		let { 0: matchText, 1: leadingSlash, 2: tagName, 3: attributes, 4: closingSlash } = match;
		const matchLength = matchText.length;
		const tagStartPos = markupPattern.lastIndex - matchLength;
		const tagEndPos = markupPattern.lastIndex;

		// A `<![CDATA[` without `]]>` stays text. No `<![CDATA[` after it has an end either, so go on
		// without looking for CDATA, rather than scan to the end of the input again at each one (issue #377).
		if (tagEndPos === data.length && matchText.startsWith('<![CDATA[')) {
			markupPattern = kMarkupPattern;
			markupPattern.lastIndex = tagStartPos + 1;
			continue;
		}

		// `/` is part of an unquoted attribute value (WHATWG HTML 13.2.5.38), so in
		// `<a href=/foo/>` the trailing slash belongs to the value, not to the tag.
		// Void elements are left alone: they never have content, so `<img src=a.png/>`
		// keeps being read leniently as a self-closed tag with `src="a.png"`.
		if (closingSlash && !leadingSlash && !voidTag.isVoidElement(tagName) && endsWithUnquotedValue(attributes)) {
			attributes += closingSlash;
			closingSlash = '';
		}

		// Add TextNode if content
		if (lastTextPos > -1) {
			if (lastTextPos + matchLength < tagEndPos) {
				const text = data.substring(lastTextPos, tagStartPos);
				// Pass a null parentNode: appendChild() sets it. Pre-setting it makes the
				// node look attached, so remove() rescans the parent's childNodes (O(n^2)).
				currentParent.appendChild(new TextNode(text, null, createRange(lastTextPos, tagStartPos)));
			}
		}

		lastTextPos = markupPattern.lastIndex;

		if (hasCDATA && matchText.startsWith('<![CDATA[')) {
			currentParent.appendChild(new TextNode(matchText, null, createRange(tagStartPos, tagEndPos)));
			continue;
		}

		// https://github.com/taoqf/node-html-parser/issues/38
		// Skip frameflag node
		if (tagName === frameflag) continue;

		// Handle comments: a comment ends at `-->` or `--!>`, `<!-->` and `<!--->` are empty, and a comment
		// without an end runs to the end of the input, less the `-`, `--` or `--!` that the input cuts
		// off (WHATWG HTML 13.2.5.43 to 13.2.5.52)
		if (matchText[1] === '!') {
			if (options.comment) {
				const closed = tagEndPos < data.length;
				const text = closed
					? matchText.slice(4, matchText.endsWith('--!>') ? -4 : -3)
					: data.substring(tagStartPos + 4, dataEndPos).replace(/(?:--!?|-)$/, '');
				currentParent.appendChild(new CommentNode(text, null, createRange(tagStartPos, closed ? tagEndPos : dataEndPos)));
			}
			continue;
		}

		/* -- Handle tag matching -- */
		// Fix tag casing if necessary
		if (lowerCaseTagName) tagName = tagName.toLowerCase();

		// Handle opening tags (ie. <this> not </that>)
		if (!leadingSlash) {
			/* Populate attributes */
			/** @type {Record<string, string>} */
			const attrs = {};
			if (kIdOrClassPattern.test(attributes)) {
				for (let attMatch; (attMatch = kAttributePattern.exec(attributes)); ) {
					const { 1: key, 2: val } = attMatch;
					if (key.length !== 2 && key.length !== 5) continue;
					const name = key.toLowerCase();
					// As in HTML, the first id / class wins; the value is decoded like getAttribute()
					if ((name === 'id' || name === 'class') && !Object.hasOwn(attrs, name)) {
						const isQuoted = val !== undefined && (val[0] === `'` || val[0] === `"`);
						const value = isQuoted ? val.slice(1, val.length - 1) : val || '';
						attrs[name] = value.includes('&') ? decodeAttribute(value) : value;
					}
				}
			}

			if (!closingSlash && !options.preserveTagNesting) {
				// One opening tag can end a cell, its row, and its table section.
				while (kElementsClosedByOpening[currentParent.rawTagName]?.[tagName]) {
					setImpliedEnd(currentParent, tagStartPos);
					stack.pop();
					currentParent = arr_back(stack);
				}
			}

			// Prevent nested A tags by terminating the last A and starting a new one : see issue #144
			if (fixNestedATags && (tagName === 'a' || tagName === 'A')) {
				if (noNestedTagIndex !== undefined) {
					stack.splice(noNestedTagIndex).forEach((el) => setImpliedEnd(el, tagStartPos));
					currentParent = arr_back(stack);
				}
				noNestedTagIndex = stack.length;
			}

			const element = new HTMLElement(
				tagName,
				attrs,
				attributes.slice(1),
				null,
				createRange(tagStartPos, tagEndPos),
				voidTag,
				options
			);
			if (attributes && attributes[0] !== ' ') {
				// Keep a line break or tab before the first attribute
				element._rawAttrsSeparator = attributes[0];
			}
			// Initialize range (end position updated later for closed tags)
			currentParent = currentParent.appendChild(element);
			stack.push(currentParent);

			// plaintext has no end tag: per the HTML standard everything after its
			// start tag up to end-of-input is raw text, never markup.
			if (kPlaintextElement.test(tagName)) {
				const text = data.substring(tagEndPos, dataEndPos);
				if (text.length > 0) {
					currentParent.appendChild(new TextNode(text, null, createRange(tagEndPos, dataEndPos)));
				}
				lastTextPos = markupPattern.lastIndex = data.length + 1;
			} else if (is_block_text_element(tagName)) {
				const normalizedTagName = lowerCaseTagName ? tagName : tagName.toLowerCase();
				const closeIndex = findBlockTextClose(data, normalizedTagName, markupPattern.lastIndex);
				const closeTagEnd = closeIndex === -1 ? -1 : data.indexOf('>', closeIndex) + 1;
				const textEndPos = closeIndex === -1 || closeTagEnd === 0 ? dataEndPos : closeIndex;

				if (element_should_be_ignore(normalizedTagName)) {
					const text = data.substring(tagEndPos, textEndPos);
					if (text.length > 0) {
						currentParent.appendChild(new TextNode(text, null, createRange(tagEndPos, textEndPos)));
					}
				}

				if (closeIndex === -1 || closeTagEnd === 0) {
					lastTextPos = markupPattern.lastIndex = data.length + 1;
				} else {
					lastTextPos = markupPattern.lastIndex = closeTagEnd;
					// Cause to be treated as self-closing, because no close found
					leadingSlash = '/';
				}
			}
		}

		// Handle closing tags or self-closed elements (ie </tag> or <br>)
		if (leadingSlash || closingSlash || voidTag.isVoidElement(tagName)) {
			while (true) {
				if (noNestedTagIndex != null && (tagName === 'a' || tagName === 'A')) noNestedTagIndex = undefined;
				if (matchesTagName(currentParent.rawTagName, tagName)) {
					// Update range end for closed tag
					currentParent.range[1] = Math.max(lastTextPos, tagEndPos) - frameFlagOffset;
					stack.pop();
					currentParent = arr_back(stack);
					break;
				} else {
					const parentTagName = currentParent.tagName;
					// Trying to close current tag, and move on
					if (kElementsClosedByClosing[parentTagName]) {
						if (kElementsClosedByClosing[parentTagName][tagName]) {
							setImpliedEnd(currentParent, tagStartPos);
							stack.pop();
							currentParent = arr_back(stack);
							continue;
						}
					}
					const openTag = currentParent.rawTagName ? currentParent.rawTagName.toLowerCase() : '';
					if (kElementsClosedByClosingExcept[openTag]) {
						const closingTag = tagName.toLowerCase();
						if (stack.length > 1) {
							const possibleContainer = stack[stack.length - 2];
							if (
								possibleContainer &&
								possibleContainer.rawTagName &&
								possibleContainer.rawTagName.toLowerCase() === closingTag &&
								!kElementsClosedByClosingExcept[openTag][closingTag]
							) {
								setImpliedEnd(currentParent, tagStartPos);
								stack.pop();
								currentParent = arr_back(stack);
								continue;
							}
						}
					}
					if (options.closeAllByClosing === true) {
						// If tag was opened, close all nested tags
						let i;
						for (i = stack.length - 2; i >= 0; i--) {
							if (matchesTagName(stack[i].rawTagName, tagName)) break;
						}
						if (i >= 0) {
							while (stack.length > i) {
								// Only the outermost one is closed by this end tag
								setImpliedEnd(currentParent, stack.length - 1 === i ? tagEndPos : tagStartPos);
								stack.pop();
								currentParent = arr_back(stack);
							}
							continue;
						}
					}
					// Use aggressive strategy to handle unmatching markups.
					break;
				}
			}
		}
	}
	// Elements that are still open end at the end of the input
	for (let i = 1; i < stack.length; i++) setImpliedEnd(stack[i], dataEndPos);
	return stack;
}

/**
 * Parses HTML and returns a root element
 * Parse a chuck of HTML source.
 * @param {string} data
 * @param {Partial<Options>} [options]
 */
export function parse(data, options = {}) {
	const stack = base_parse(data, options);

	const [root] = stack;
	while (stack.length > 1) {
		// Handle each error elements.
		const last = stack.pop();
		if (!last) break;
		const oneBefore = arr_back(stack);
		// plaintext ends at end-of-input by definition, raw-text/RCDATA elements
		// keep their content as text, and template contents are inert in browsers. Dropping them
		// here would reparent text that may contain markup into a context where
		// it is parsed as live HTML, so they are kept and implicitly closed.
		if (last && kElementsKeptAtEOF.has(options.lowerCaseTagName ? last.rawTagName : last.rawTagName.toLowerCase())) {
			continue;
		}
		if (last.parentNode && last.parentNode.parentNode) {
			if (last.parentNode === oneBefore && last.tagName === oneBefore.tagName) {
				// Pair error case <h3> <h3> handle : Fixes to <h3> </h3>
				// this is wrong, becouse this will put the H3 outside the current right position which should be inside the current Html Element, see issue 152 for more info
				if (options.parseNoneClosedTags !== true) {
					oneBefore.removeChild(last);
					reparentChildren(last, /** @type {HTMLElement} */ (oneBefore.parentNode));
					stack.pop();
				}
			} else {
				// Single error  <div> <h3> </div> handle: Just removes <h3>
				// Why remove? this is already a HtmlElement and the missing <H3> is already added in this case. see issue 152 for more info
				if (options.parseNoneClosedTags !== true) {
					oneBefore.removeChild(last);
					reparentChildren(last, oneBefore);
				}
			}
		} else {
			// If it's final element just skip.
		}
	}
	return root;
}

/**
 * Parses content that is set on an element. As when parsing a document, the content
 * of script and style is raw text, unless blockTextElements leaves the element out.
 * @param {HTMLElement} el
 * @param {string} content
 * @param {Partial<Options>} options
 */
function parseContent(el, content, options) {
	const blockTextTags = options.blockTextElements && Object.keys(options.blockTextElements);
	if (!isRawTextElement(el) || (blockTextTags && !blockTextTags.some((tag) => tag.toLowerCase() === el.localName))) {
		return parse(content, options);
	}
	const root = new HTMLElement(null, {});
	if (content) root.append(content);
	return root;
}

/**
 * @param {HTMLElement} source
 * @param {HTMLElement} parent
 */
function reparentChildren(source, parent) {
	const children = source.childNodes;
	source.childNodes = [];
	for (const child of children) {
		// Detach in bulk: appendChild() would otherwise filter the shrinking source
		// array once per child, making repair quadratic in the number of siblings.
		child.parentNode = null;
		parent.appendChild(child);
	}
}

/**
 * Resolves a list of {@link NodeInsertable} to a list of nodes,
 * and removes nodes from any potential parent.
 * @param {(string | Node)[]} insertable
 */
function resolveInsertable(insertable) {
	return insertable.map((val) => {
		if (typeof val === 'string') {
			return new TextNode(val);
		}
		val.remove();
		return val;
	});
}

/**
 * Inserts nodes before (offset 0) or after (offset 1) an element, which may be one of them.
 * @param {HTMLElement} el
 * @param {NodeInsertable[]} insertable
 * @param {0 | 1} offset
 */
function insertBeside(el, insertable, offset) {
	const parent = el.parentNode;
	if (!parent) return;
	// As in the DOM, the place is given by the next sibling that is not one of the nodes to insert.
	const moved = new Set(insertable);
	const siblings = parent.childNodes;
	let place = siblings.indexOf(el) + offset;
	while (place < siblings.length && moved.has(siblings[place])) place++;
	const next = siblings[place];
	const nodes = resolveInsertable(insertable);
	resetParent(nodes, parent);
	// The place changes only when some of the nodes came out of this parent, which then has a new list.
	if (parent.childNodes !== siblings) place = next ? parent.childNodes.indexOf(next) : parent.childNodes.length;
	parent.childNodes.splice(place, 0, ...nodes);
}

/**
 * Removes nodes from their parents, in one pass per parent.
 * @param {Node[]} nodes
 */
function detach(nodes) {
	const moved = new Set(nodes);
	const parents = new Set(nodes.map((node) => node.parentNode));
	for (const parent of parents) {
		if (parent) parent.childNodes = parent.childNodes.filter((child) => !moved.has(child));
	}
	resetParent(nodes, null);
}

/**
 * @param {Node[]} nodes
 * @param {HTMLElement | null} parent
 */
function resetParent(nodes, parent) {
	return nodes.map((node) => {
		node.parentNode = parent;
		return node;
	});
}

/**
 * Depth-first search that visits every node, comments and text included
 * @param {(node: Node) => boolean} test
 * @param {Node[]} nodes
 * @returns {Node | null}
 */
function findOne(test, nodes) {
	for (const node of nodes) {
		if (test(node)) return node;
		if (node.childNodes?.length) {
			const found = findOne(test, node.childNodes);
			if (found) return found;
		}
	}
	return null;
}

/**
 * @template T
 * @param {T[]} stack
 */
function arr_back(stack) {
	return stack[stack.length - 1];
}
