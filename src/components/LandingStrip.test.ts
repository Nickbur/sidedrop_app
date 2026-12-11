import { describe, expect, it } from 'vitest';
import LandingStrip from './LandingStrip.vue';
import { i18n } from '../i18n';
import { render } from '../test/render';

/** "How it works" under the transfers: the three steps, who sees what, and where to check it. */

const t = i18n.global.t;

describe('LandingStrip', () => {
    it('lists the three steps and says who sees what', async () => {
        const { wrapper } = await render(LandingStrip);

        expect(wrapper.find('h2').text()).toBe(t('landing.title'));
        expect(wrapper.findAll('ol li').map((li) => li.text())).toEqual([
            t('landing.open'),
            t('landing.pair'),
            t('landing.drop'),
        ]);
        expect(wrapper.find('p').text()).toBe(t('landing.seen'));
    });

    it('links to the privacy notes and the source in new tabs', async () => {
        const { wrapper } = await render(LandingStrip);
        const links = wrapper.findAll('a');

        expect(links.map((a) => [a.text(), a.attributes('href')])).toEqual([
            [t('landing.privacy'), 'https://burakov.net/projects/sidedrop/privacy/'],
            [t('landing.source'), 'https://github.com/Nickbur/sidedrop_app'],
        ]);
        expect(links.every((a) => a.attributes('target') === '_blank' && a.attributes('rel') === 'noopener')).toBe(
            true,
        );
    });

    it('speaks Russian when the reader does', async () => {
        i18n.global.locale.value = 'ru';
        const { wrapper } = await render(LandingStrip);
        expect(wrapper.find('h2').text()).toBe('Как это работает');
    });
});
