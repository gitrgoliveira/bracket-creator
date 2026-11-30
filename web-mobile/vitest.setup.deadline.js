// bc-slwl: the request deadline is learned page-wide (request_deadline.jsx),
// so a test whose request timed out would hand the next test a doubled
// deadline. Each test starts from the floor. Shared by vitest.setup.js and
// vitest.setup.render.js.
import { beforeEach } from 'vitest';
import { _resetRequestDeadline } from './js/request_deadline.jsx';

beforeEach(() => {
  _resetRequestDeadline();
});
