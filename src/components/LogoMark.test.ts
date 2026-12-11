import { describe, expect, it } from 'vitest';
import { defineComponent, h } from 'vue';
import { mount } from '@vue/test-utils';
import LogoMark from './LogoMark.vue';

/**
 * The "two screens" mark: two screens in the text colour, the gap between them cut out by a mask, and the file
 * circle in the accent colour. A mask is found by id, so two marks on a page need two ids.
 */

describe('LogoMark', () => {
    it('cuts the gap out of both screens with its own mask', () => {
        const wrapper = mount(LogoMark);
        const id = wrapper.find('mask').attributes('id');

        expect(id).toBeTruthy();
        expect(wrapper.find('g').attributes('mask')).toBe(`url(#${id})`);
        expect(wrapper.findAll('g rect')).toHaveLength(2);
        expect(wrapper.find('circle.file').attributes('r')).toBe('10');
        expect(wrapper.attributes('aria-hidden')).toBe('true');
    });

    it('gives every mark on a page a different mask id', () => {
        const pair = defineComponent({ render: () => [h(LogoMark), h(LogoMark)] });
        const [first, second] = mount(pair).findAll('mask');

        expect(first!.attributes('id')).not.toBe(second!.attributes('id'));
    });
});
