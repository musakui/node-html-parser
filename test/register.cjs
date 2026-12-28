const Module = require('node:module');
const path = require('node:path');

const target = path.resolve(__dirname, '../src/index.js');
const resolveFilename = Module._resolveFilename;
Module._resolveFilename = function (request, ...rest) {
	return request === '@test/test-target' ? target : resolveFilename.call(this, request, ...rest);
};

process.env.TEST_TARGET ??= 'dist';
