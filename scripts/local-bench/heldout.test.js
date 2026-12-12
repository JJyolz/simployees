// Held-out acceptance tests for the LOCAL benchmark. Never shown to the employees.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toCsv } from './src/csv.js';

test('header and rows in column order', () => assert.equal(toCsv([{ b: 2, a: 1 }], ['a', 'b']), 'a,b\n1,2\n'));
test('no rows gives the header only', () => assert.equal(toCsv([], ['x', 'y']), 'x,y\n'));
test('missing, null and undefined are empty', () => assert.equal(toCsv([{ a: null, b: undefined }], ['a', 'b', 'c']), 'a,b,c\n,,\n'));
test('numbers and booleans', () => assert.equal(toCsv([{ n: 1.5, t: true, f: false, z: 0 }], ['n', 't', 'f', 'z']), 'n,t,f,z\n1.5,true,false,0\n'));
test('a comma is quoted', () => assert.equal(toCsv([{ a: 'x,y' }], ['a']), 'a\n"x,y"\n'));
test('a double quote is doubled and quoted', () => assert.equal(toCsv([{ a: 'say "hi"' }], ['a']), 'a\n"say ""hi"""\n'));
test('a newline is quoted', () => assert.equal(toCsv([{ a: 'l1\nl2' }], ['a']), 'a\n"l1\nl2"\n'));
test('plain text is not quoted', () => assert.equal(toCsv([{ a: 'plain text' }], ['a']), 'a\nplain text\n'));
test('several rows', () => assert.equal(toCsv([{ a: 1 }, { a: 2 }, { a: 3 }], ['a']), 'a\n1\n2\n3\n'));
test('rows that is not an array throws TypeError', () => assert.throws(() => toCsv('nope', ['a']), TypeError));
test('empty columns throws TypeError', () => assert.throws(() => toCsv([], []), TypeError));
test('a column that is not a string throws TypeError', () => assert.throws(() => toCsv([], ['a', 3]), TypeError));
