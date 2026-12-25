import { expect, formError, PEOPLE, signUp, test } from '../fixtures';

/**
 * A form that comes back with an error keeps what was typed. React 19 clears a form's
 * fields after its action runs, error or not; `lib/submit-form.ts` prevents it.
 */
test('a failed sign-in keeps the email', async ({ page }) => {
  await page.goto('/sign-in');
  await page.getByLabel('Email').fill(PEOPLE.alma.email);
  await page.getByLabel('Password').fill('not-the-password');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(formError(page)).toBeVisible();
  await expect(page.getByLabel('Email')).toHaveValue(PEOPLE.alma.email);
});

test('a refused sign-up keeps the name and the email', async ({ page }) => {
  await page.goto('/sign-up');
  await page.getByLabel('Name').fill('Second Alma');
  await page.getByLabel('Email').fill(PEOPLE.alma.email);
  await page.getByLabel('Password').fill('long-enough-password');
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(formError(page)).toBeVisible();
  await expect(page.getByLabel('Name')).toHaveValue('Second Alma');
  await expect(page.getByLabel('Email')).toHaveValue(PEOPLE.alma.email);
});

test('a refused collection name stays in the box', async ({ page }) => {
  await signUp(page, 'keep');
  // Every new account already has this collection.
  await page.getByLabel('New collection').fill('My documents');
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(formError(page)).toBeVisible();
  await expect(page.getByLabel('New collection')).toHaveValue('My documents');
});
