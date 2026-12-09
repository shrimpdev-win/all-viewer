async function selectFilters(page, keys) {
  const trigger = page.locator('#type-filter');
  if (await trigger.getAttribute('aria-expanded') !== 'true') await trigger.click();
  const popover = page.locator('#type-filter-popover');
  const reset = popover.locator('.type-filter-reset');
  if (await reset.isEnabled()) await reset.click();
  for (const key of keys) await popover.locator('input[data-filter-key="' + key + '"]').check();
  await popover.locator('.type-filter-close').click();
}

function resetFilters(page) {
  return selectFilters(page, []);
}

module.exports = { selectFilters, resetFilters };
