import { NodeType } from './node.js';

/** @import { HTMLElement } from './html' */
/** @import { Node } from './node' */

/**
 * @param {Node} node
 * @returns {node is HTMLElement}
 */
export function isTag(node) {
	return node && node.nodeType === NodeType.ELEMENT_NODE;
}

/**
 * @param {HTMLElement} elem
 * @param {string} name
 */
export function getAttributeValue(elem, name) {
	return isTag(elem) ? elem.getAttribute(name) : undefined;
}

/** @param {HTMLElement} elem */
export function getName(elem) {
	return (elem?.rawTagName || '').toLowerCase();
}

/** @param {Node} node */
export function getChildren(node) {
	return node?.childNodes;
}

/** @param {Node} node */
export function getParent(node) {
	return node?.parentNode ?? null;
}

/** @param {Node} node */
export function getText(node) {
	return node.text;
}

/** @param {Node[]} nodes */
export function removeSubsets(nodes) {
	// a node is blanked out while its ancestors are checked
	const slots = /** @type {(Node | null)[]} */ (nodes);
	let idx = nodes.length;

	// Check if each node (or one of its ancestors) is already contained in the array.
	while (--idx > -1) {
		const node = nodes[idx];
		/** @type {Node | null} */
		let ancestor = node;

		// Temporarily remove the node under consideration
		slots[idx] = null;

		while (ancestor) {
			if (nodes.indexOf(ancestor) > -1) {
				nodes.splice(idx, 1);
				break;
			}
			ancestor = ancestor.parentNode;
		}

		// If the node has been found to be unique, re-insert it.
		if (!ancestor) {
			nodes[idx] = node;
		}
	}

	return nodes;
}

/** @param {Node} node */
export function getSiblings(node) {
	if (node.parentNode) return node.parentNode.childNodes;
	// A detached element is its own only sibling, but the nameless parse root isn't a child.
	return isTag(node) && node.rawTagName ? [node] : [];
}

/**
 * @param {HTMLElement} elem
 * @param {string} name
 */
export function hasAttrib(elem, name) {
	return isTag(elem) && elem.getAttribute(name) !== undefined;
}
