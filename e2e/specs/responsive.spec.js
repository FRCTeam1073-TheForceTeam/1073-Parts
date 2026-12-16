import { test, expect } from '../support/fixtures.js';
import { openTab } from '../support/ui.js';

// A phone-width screen. The page must not scroll sideways, or the content is cut off.
test.use({ viewport: { width: 390, height: 844 } });

async function expectNoSidewaysScroll(page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, 'page is wider than the screen').toBeLessThanOrEqual(0);
}

test('the sign-in screen fits a phone', async ({ anonPage }) => {
  await anonPage.goto('/');
  await expect(anonPage.getByRole('button', { name: 'Sign in' })).toBeVisible();
  await expectNoSidewaysScroll(anonPage);
});

for (const tab of ['Board', 'Orders', 'Inventory', 'Carts', 'Budget', 'Settings']) {
  test(`the ${tab} tab fits a phone`, async ({ mentorPage }) => {
    await openTab(mentorPage, tab);
    // Tabs in the bottom bar show as selected themselves; ones in its More menu show on More.
    const nav = mentorPage.getByRole('navigation');
    const button = nav.getByRole('button', { name: new RegExp(`^${tab}`) });
    await expect(await button.isVisible() ? button : nav.getByRole('button', { name: 'More' })).toHaveClass(/active/);
    await expectNoSidewaysScroll(mentorPage);
  });
}

test('the Software board fits a phone, with columns as wide as the Mechanical board', async ({ mentorPage }) => {
  await mentorPage.goto('/');
  await mentorPage.getByRole('button', { name: /switch side/ }).click();
  await mentorPage.getByRole('menuitemradio', { name: /^Software/ }).click();
  const column = mentorPage.locator('.swboard .kcol').first();
  await expect(column).toBeVisible();
  // The board's own column rule once won over the phone layout, squeezing columns to 185px.
  const width = await column.evaluate((el) => el.getBoundingClientRect().width);
  expect(width, 'Software board column width').toBeGreaterThanOrEqual(290);
  await expectNoSidewaysScroll(mentorPage);
});

test.describe('a tablet-width screen', () => {
  test.use({ viewport: { width: 900, height: 900 } });

  test('Software board columns stay wide enough for a card\'s tags on one row', async ({ mentorPage }) => {
    await mentorPage.goto('/');
    await mentorPage.getByRole('button', { name: /switch side/ }).click();
    await mentorPage.getByRole('menuitemradio', { name: /^Software/ }).click();
    const column = mentorPage.locator('.swboard .kcol:not(.sw-backlog)').first();
    await expect(column).toBeVisible();
    // Between phone and desktop widths the columns once shrank to 185px and a priority tag wrapped onto its own line.
    const width = await column.evaluate((el) => el.getBoundingClientRect().width);
    expect(width, 'Software board column width').toBeGreaterThanOrEqual(230);
    await expectNoSidewaysScroll(mentorPage);
  });
});
