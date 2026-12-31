// Half of web/'s unit suites. See tests/web-suites.mjs.
import { test } from 'node:test';
import { checkWebSuites, noWeb } from './web-suites.mjs';

test('web suites, part 2 of 2 (#2185)', { skip: noWeb }, () => checkWebSuites(2));
