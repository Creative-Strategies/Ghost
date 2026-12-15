import {describe, expect, it} from 'vitest';
import {isSameEmailAddress} from '../../../../../../core/server/services/members/members-api/utils/same-email-address';

describe('Member email matching', function () {
    it('folds ASCII case only', function () {
        expect(isSameEmailAddress('SUE@example.com', 'sue@example.com')).toBe(true);
        expect(isSameEmailAddress('Zoë@example.com', 'Zoe@example.com')).toBe(false);
        expect(isSameEmailAddress(null, null)).toBe(false);
    });
});
