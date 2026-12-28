import { HTMLElement, parse, base_parse } from './html.js';
import { Node, NodeType, CommentNode, TextNode } from './node.js';

/**
 * @param {string} data
 * @param {Partial<import('./types').Options>} [options]
 */
function valid(data, options = {}) {
	const stack = base_parse(data, options);
	return stack.length === 1;
}

export { parse, HTMLElement, CommentNode, valid, Node, TextNode, NodeType };
export default parse;
