import { describe, expect, it } from 'vitest';
import { guardEdit } from '../../../src/cli/commands/guardEditCommand';

describe('guardEdit', () => {
	it('is a compatibility no-op that always returns 0', async () => {
		expect(await guardEdit()).toBe(0);
	});
});
