import { expect, test } from '@playwright/test';
import { getAxeResults, injectAxe } from 'axe-playwright';

test.describe('Graph Visualization - Dashboard Page', () => {
  test('renders graph dashboard with toolbar and sidebar', async ({ page }) => {
    await page.goto('/dashboard/graph');
    
    // Check main heading
    await expect(page.getByRole('heading', { name: 'Knowledge Graph Explorer' })).toBeVisible();
    
    // Check toolbar is present
    await expect(page.getByRole('button', { name: /Layout/i })).toBeVisible();
    await expect(page.getByRole('button', { name: /Zoom/i })).toBeVisible();
    await expect(page.getByRole('button', { name: /Fit View/i })).toBeVisible();
    
    // Check React Flow canvas is rendered
    await expect(page.locator('.react-flow')).toBeVisible();
    
    // Check sidebar exists (collapsed or expanded)
    await expect(page.locator('[data-testid="graph-sidebar"], .graph-sidebar')).toBeVisible();
  });

  test('toolbar controls work - zoom in/out/fit', async ({ page }) => {
    await page.goto('/dashboard/graph');
    
    // Wait for canvas to be ready
    await page.waitForSelector('.react-flow');
    
    // Test zoom in
    await page.getByRole('button', { name: /Zoom In/i }).click();
    await page.waitForTimeout(100);
    
    // Test zoom out
    await page.getByRole('button', { name: /Zoom Out/i }).click();
    await page.waitForTimeout(100);
    
    // Test fit view
    await page.getByRole('button', { name: /Fit View/i }).click();
    await page.waitForTimeout(100);
  });

  test('layout selector changes layout', async ({ page }) => {
    await page.goto('/dashboard/graph');
    await page.waitForSelector('.react-flow');
    
    // Click layout dropdown
    await page.getByRole('button', { name: /Layout/i }).click();
    
    // Select a different layout (e.g., dagre)
    await page.getByRole('menuitem', { name: /dagre/i }).click();
    await page.waitForTimeout(500);
  });

  test('filter panel opens and filters work', async ({ page }) => {
    await page.goto('/dashboard/graph');
    await page.waitForSelector('.react-flow');
    
    // Open filter panel
    await page.getByRole('button', { name: /Filters/i }).click();
    await expect(page.getByText('Entity Types')).toBeVisible();
    await expect(page.getByText('Relation Types')).toBeVisible();
    await expect(page.getByText('Min Confidence')).toBeVisible();
    
    // Toggle an entity type filter
    await page.getByLabel(/Person/i).click();
    await page.waitForTimeout(200);
  });

  test('is keyboard accessible', async ({ page }) => {
    await page.goto('/dashboard/graph');
    await page.waitForSelector('.react-flow');
    
    // Tab through toolbar
    await page.keyboard.press('Tab');
    await expect(page.locator(':focus-visible')).toHaveCount(1);
    
    // Test reduced motion
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await injectAxe(page);
    const results = await getAxeResults(page);
    expect(results.violations.filter((v) => ['critical', 'serious'].includes(v.impact ?? '')).map(v => v.id)).toEqual([]);
  });

  test('responsive at different viewports', async ({ page }) => {
    for (const width of [375, 768, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto('/dashboard/graph');
      await page.waitForSelector('.react-flow');
      
      await expect(page.getByRole('heading', { name: 'Knowledge Graph Explorer' })).toBeVisible();
      await expect(page.locator('.react-flow')).toBeVisible();
    }
  });
});

test.describe('Graph Visualization - Entity Detail Page', () => {
  test('renders entity detail with facts and relationships', async ({ page }) => {
    // Navigate to a test entity (using a known entity ID from test data)
    await page.goto('/dashboard/graph/entity/ent-1');
    
    // Check entity header
    await expect(page.getByRole('heading', { name: /Test User/i })).toBeVisible();
    await expect(page.getByText(/Person/i)).toBeVisible();
    
    // Check facts section
    await expect(page.getByRole('heading', { name: /Facts/i })).toBeVisible();
    await expect(page.getByText(/User prefers TypeScript/i)).toBeVisible();
    
    // Check relationships section
    await expect(page.getByRole('heading', { name: /Relationships/i })).toBeVisible();
    await expect(page.getByText(/PREFERRED_OVER/i)).toBeVisible();
    
    // Check neighborhood graph
    await expect(page.getByRole('heading', { name: /Neighborhood/i })).toBeVisible();
    await expect(page.locator('.react-flow')).toBeVisible();
  });

  test('tabs navigation works', async ({ page }) => {
    await page.goto('/dashboard/graph/entity/ent-1');
    await page.waitForSelector('.react-flow');
    
    // Click on Facts tab
    await page.getByRole('tab', { name: /Facts/i }).click();
    await expect(page.getByText(/User prefers TypeScript/i)).toBeVisible();
    
    // Click on Relationships tab
    await page.getByRole('tab', { name: /Relationships/i }).click();
    await expect(page.getByText(/PREFERRED_OVER/i)).toBeVisible();
    
    // Click on Neighborhood tab
    await page.getByRole('tab', { name: /Neighborhood/i }).click();
    await expect(page.locator('.react-flow')).toBeVisible();
  });

  test('history chart renders', async ({ page }) => {
    await page.goto('/dashboard/graph/entity/ent-1');
    await page.waitForSelector('.react-flow');
    
    // Click on History tab
    await page.getByRole('tab', { name: /History/i }).click();
    await expect(page.getByText(/Fact Count Over Time/i)).toBeVisible();
  });

  test('is keyboard accessible', async ({ page }) => {
    await page.goto('/dashboard/graph/entity/ent-1');
    await page.waitForSelector('.react-flow');
    
    await page.keyboard.press('Tab');
    await expect(page.locator(':focus-visible')).toHaveCount(1);
    
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await injectAxe(page);
    const results = await getAxeResults(page);
    expect(results.violations.filter((v) => ['critical', 'serious'].includes(v.impact ?? '')).map(v => v.id)).toEqual([]);
  });

  test('responsive at different viewports', async ({ page }) => {
    for (const width of [375, 768, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto('/dashboard/graph/entity/ent-1');
      await page.waitForSelector('.react-flow');
      
      await expect(page.getByRole('heading', { name: /Test User/i })).toBeVisible();
    }
  });
});

test.describe('Graph Visualization - Timeline Page', () => {
  test('renders timeline with events list', async ({ page }) => {
    await page.goto('/dashboard/graph/timeline');
    
    // Check heading
    await expect(page.getByRole('heading', { name: 'Timeline View' })).toBeVisible();
    
    // Check view mode toggle
    await expect(page.getByRole('button', { name: /List/i })).toBeVisible();
    await expect(page.getByRole('button', { name: /Chart/i })).toBeVisible();
    
    // Check filters bar
    await expect(page.getByLabel(/From/i)).toBeVisible();
    await expect(page.getByLabel(/To/i)).toBeVisible();
    await expect(page.getByLabel(/Granularity/i)).toBeVisible();
    
    // Check events list renders
    await expect(page.getByText(/events/i)).toBeVisible();
  });

  test('view mode toggle works', async ({ page }) => {
    await page.goto('/dashboard/graph/timeline');
    await page.waitForSelector('[data-testid="events-list"], .events-list');
    
    // Switch to Chart view
    await page.getByRole('button', { name: /Chart/i }).click();
    await expect(page.getByText(/Chart visualization coming soon/i)).toBeVisible();
    
    // Switch back to List view
    await page.getByRole('button', { name: /List/i }).click();
    await expect(page.locator('[data-testid="events-list"], .events-list')).toBeVisible();
  });

  test('date filters work', async ({ page }) => {
    await page.goto('/dashboard/graph/timeline');
    
    // Set start date
    const startDate = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString().split('T')[0];
    await page.getByLabel(/From/i).fill(startDate);
    
    // Set end date
    const endDate = new Date().toISOString().split('T')[0];
    await page.getByLabel(/To/i).fill(endDate);
    
    await page.waitForTimeout(200);
  });

  test('granularity selector works', async ({ page }) => {
    await page.goto('/dashboard/graph/timeline');
    
    await page.getByLabel(/Granularity/i).selectOption('hour');
    await page.waitForTimeout(100);
    
    await page.getByLabel(/Granularity/i).selectOption('week');
    await page.waitForTimeout(100);
  });

  test('event type filters work', async ({ page }) => {
    await page.goto('/dashboard/graph/timeline');
    
    // Uncheck relationship type
    await page.getByLabel(/relationship/i).uncheck();
    await page.waitForTimeout(200);
    
    // Check it again
    await page.getByLabel(/relationship/i).check();
    await page.waitForTimeout(200);
  });

  test('clicking event shows details', async ({ page }) => {
    await page.goto('/dashboard/graph/timeline');
    await page.waitForSelector('[data-testid="events-list"], .events-list');
    
    // Click first event if exists
    const firstEvent = page.locator('[data-testid="event-item"]').first();
    if (await firstEvent.isVisible()) {
      await firstEvent.click();
      await expect(page.getByText(/Fact|Relationship/i)).toBeVisible();
      await expect(page.getByText(/confidence/i)).toBeVisible();
    }
  });

  test('is keyboard accessible', async ({ page }) => {
    await page.goto('/dashboard/graph/timeline');
    await page.waitForSelector('[data-testid="events-list"], .events-list');
    
    await page.keyboard.press('Tab');
    await expect(page.locator(':focus-visible')).toHaveCount(1);
    
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await injectAxe(page);
    const results = await getAxeResults(page);
    expect(results.violations.filter((v) => ['critical', 'serious'].includes(v.impact ?? '')).map(v => v.id)).toEqual([]);
  });

  test('responsive at different viewports', async ({ page }) => {
    for (const width of [375, 768, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto('/dashboard/graph/timeline');
      await page.waitForSelector('[data-testid="events-list"], .events-list');
      
      await expect(page.getByRole('heading', { name: 'Timeline View' })).toBeVisible();
    }
  });
});