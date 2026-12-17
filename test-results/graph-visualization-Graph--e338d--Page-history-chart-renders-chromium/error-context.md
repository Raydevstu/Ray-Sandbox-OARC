# Instructions

- Following Playwright test failed.
- Explain why, be concise, respect Playwright best practices.
- Provide a snippet of code with the fix, if possible.

# Test info

- Name: graph-visualization.spec.ts >> Graph Visualization - Entity Detail Page >> history chart renders
- Location: tests\e2e\graph-visualization.spec.ts:135:7

# Error details

```
Test timeout of 30000ms exceeded.
```

```
Error: page.waitForSelector: Test timeout of 30000ms exceeded.
Call log:
  - waiting for locator('.react-flow') to be visible

```

# Page snapshot

```yaml
- generic [active] [ref=e1]:
  - generic [ref=e3]:
    - heading "Entity Not Found" [level=2] [ref=e6]
    - paragraph [ref=e7]: Unexpected token 'I', "Internal S"... is not valid JSON
    - link "Back to Graph" [ref=e8] [cursor=pointer]:
      - /url: /dashboard/graph
  - button "Open Next.js Dev Tools" [ref=e14] [cursor=pointer]
  - alert [ref=e18]
```

# Test source

```ts
  37  |     // Test fit view
  38  |     await page.getByRole('button', { name: /Fit View/i }).click();
  39  |     await page.waitForTimeout(100);
  40  |   });
  41  | 
  42  |   test('layout selector changes layout', async ({ page }) => {
  43  |     await page.goto('/dashboard/graph');
  44  |     await page.waitForSelector('.react-flow');
  45  |     
  46  |     // Click layout dropdown
  47  |     await page.getByRole('button', { name: /Layout/i }).click();
  48  |     
  49  |     // Select a different layout (e.g., dagre)
  50  |     await page.getByRole('menuitem', { name: /dagre/i }).click();
  51  |     await page.waitForTimeout(500);
  52  |   });
  53  | 
  54  |   test('filter panel opens and filters work', async ({ page }) => {
  55  |     await page.goto('/dashboard/graph');
  56  |     await page.waitForSelector('.react-flow');
  57  |     
  58  |     // Open filter panel
  59  |     await page.getByRole('button', { name: /Filters/i }).click();
  60  |     await expect(page.getByText('Entity Types')).toBeVisible();
  61  |     await expect(page.getByText('Relation Types')).toBeVisible();
  62  |     await expect(page.getByText('Min Confidence')).toBeVisible();
  63  |     
  64  |     // Toggle an entity type filter
  65  |     await page.getByLabel(/Person/i).click();
  66  |     await page.waitForTimeout(200);
  67  |   });
  68  | 
  69  |   test('is keyboard accessible', async ({ page }) => {
  70  |     await page.goto('/dashboard/graph');
  71  |     await page.waitForSelector('.react-flow');
  72  |     
  73  |     // Tab through toolbar
  74  |     await page.keyboard.press('Tab');
  75  |     await expect(page.locator(':focus-visible')).toHaveCount(1);
  76  |     
  77  |     // Test reduced motion
  78  |     await page.emulateMedia({ reducedMotion: 'reduce' });
  79  |     await injectAxe(page);
  80  |     const results = await getAxeResults(page);
  81  |     expect(results.violations.filter((v) => ['critical', 'serious'].includes(v.impact ?? '')).map(v => v.id)).toEqual([]);
  82  |   });
  83  | 
  84  |   test('responsive at different viewports', async ({ page }) => {
  85  |     for (const width of [375, 768, 1440]) {
  86  |       await page.setViewportSize({ width, height: 900 });
  87  |       await page.goto('/dashboard/graph');
  88  |       await page.waitForSelector('.react-flow');
  89  |       
  90  |       await expect(page.getByRole('heading', { name: 'Knowledge Graph Explorer' })).toBeVisible();
  91  |       await expect(page.locator('.react-flow')).toBeVisible();
  92  |     }
  93  |   });
  94  | });
  95  | 
  96  | test.describe('Graph Visualization - Entity Detail Page', () => {
  97  |   test('renders entity detail with facts and relationships', async ({ page }) => {
  98  |     // Navigate to a test entity (using a known entity ID from test data)
  99  |     await page.goto('/dashboard/graph/entity/ent-1');
  100 |     
  101 |     // Check entity header
  102 |     await expect(page.getByRole('heading', { name: /Test User/i })).toBeVisible();
  103 |     await expect(page.getByText(/Person/i)).toBeVisible();
  104 |     
  105 |     // Check facts section
  106 |     await expect(page.getByRole('heading', { name: /Facts/i })).toBeVisible();
  107 |     await expect(page.getByText(/User prefers TypeScript/i)).toBeVisible();
  108 |     
  109 |     // Check relationships section
  110 |     await expect(page.getByRole('heading', { name: /Relationships/i })).toBeVisible();
  111 |     await expect(page.getByText(/PREFERRED_OVER/i)).toBeVisible();
  112 |     
  113 |     // Check neighborhood graph
  114 |     await expect(page.getByRole('heading', { name: /Neighborhood/i })).toBeVisible();
  115 |     await expect(page.locator('.react-flow')).toBeVisible();
  116 |   });
  117 | 
  118 |   test('tabs navigation works', async ({ page }) => {
  119 |     await page.goto('/dashboard/graph/entity/ent-1');
  120 |     await page.waitForSelector('.react-flow');
  121 |     
  122 |     // Click on Facts tab
  123 |     await page.getByRole('tab', { name: /Facts/i }).click();
  124 |     await expect(page.getByText(/User prefers TypeScript/i)).toBeVisible();
  125 |     
  126 |     // Click on Relationships tab
  127 |     await page.getByRole('tab', { name: /Relationships/i }).click();
  128 |     await expect(page.getByText(/PREFERRED_OVER/i)).toBeVisible();
  129 |     
  130 |     // Click on Neighborhood tab
  131 |     await page.getByRole('tab', { name: /Neighborhood/i }).click();
  132 |     await expect(page.locator('.react-flow')).toBeVisible();
  133 |   });
  134 | 
  135 |   test('history chart renders', async ({ page }) => {
  136 |     await page.goto('/dashboard/graph/entity/ent-1');
> 137 |     await page.waitForSelector('.react-flow');
      |                ^ Error: page.waitForSelector: Test timeout of 30000ms exceeded.
  138 |     
  139 |     // Click on History tab
  140 |     await page.getByRole('tab', { name: /History/i }).click();
  141 |     await expect(page.getByText(/Fact Count Over Time/i)).toBeVisible();
  142 |   });
  143 | 
  144 |   test('is keyboard accessible', async ({ page }) => {
  145 |     await page.goto('/dashboard/graph/entity/ent-1');
  146 |     await page.waitForSelector('.react-flow');
  147 |     
  148 |     await page.keyboard.press('Tab');
  149 |     await expect(page.locator(':focus-visible')).toHaveCount(1);
  150 |     
  151 |     await page.emulateMedia({ reducedMotion: 'reduce' });
  152 |     await injectAxe(page);
  153 |     const results = await getAxeResults(page);
  154 |     expect(results.violations.filter((v) => ['critical', 'serious'].includes(v.impact ?? '')).map(v => v.id)).toEqual([]);
  155 |   });
  156 | 
  157 |   test('responsive at different viewports', async ({ page }) => {
  158 |     for (const width of [375, 768, 1440]) {
  159 |       await page.setViewportSize({ width, height: 900 });
  160 |       await page.goto('/dashboard/graph/entity/ent-1');
  161 |       await page.waitForSelector('.react-flow');
  162 |       
  163 |       await expect(page.getByRole('heading', { name: /Test User/i })).toBeVisible();
  164 |     }
  165 |   });
  166 | });
  167 | 
  168 | test.describe('Graph Visualization - Timeline Page', () => {
  169 |   test('renders timeline with events list', async ({ page }) => {
  170 |     await page.goto('/dashboard/graph/timeline');
  171 |     
  172 |     // Check heading
  173 |     await expect(page.getByRole('heading', { name: 'Timeline View' })).toBeVisible();
  174 |     
  175 |     // Check view mode toggle
  176 |     await expect(page.getByRole('button', { name: /List/i })).toBeVisible();
  177 |     await expect(page.getByRole('button', { name: /Chart/i })).toBeVisible();
  178 |     
  179 |     // Check filters bar
  180 |     await expect(page.getByLabel(/From/i)).toBeVisible();
  181 |     await expect(page.getByLabel(/To/i)).toBeVisible();
  182 |     await expect(page.getByLabel(/Granularity/i)).toBeVisible();
  183 |     
  184 |     // Check events list renders
  185 |     await expect(page.getByText(/events/i)).toBeVisible();
  186 |   });
  187 | 
  188 |   test('view mode toggle works', async ({ page }) => {
  189 |     await page.goto('/dashboard/graph/timeline');
  190 |     await page.waitForSelector('[data-testid="events-list"], .events-list');
  191 |     
  192 |     // Switch to Chart view
  193 |     await page.getByRole('button', { name: /Chart/i }).click();
  194 |     await expect(page.getByText(/Chart visualization coming soon/i)).toBeVisible();
  195 |     
  196 |     // Switch back to List view
  197 |     await page.getByRole('button', { name: /List/i }).click();
  198 |     await expect(page.locator('[data-testid="events-list"], .events-list')).toBeVisible();
  199 |   });
  200 | 
  201 |   test('date filters work', async ({ page }) => {
  202 |     await page.goto('/dashboard/graph/timeline');
  203 |     
  204 |     // Set start date
  205 |     const startDate = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString().split('T')[0];
  206 |     await page.getByLabel(/From/i).fill(startDate);
  207 |     
  208 |     // Set end date
  209 |     const endDate = new Date().toISOString().split('T')[0];
  210 |     await page.getByLabel(/To/i).fill(endDate);
  211 |     
  212 |     await page.waitForTimeout(200);
  213 |   });
  214 | 
  215 |   test('granularity selector works', async ({ page }) => {
  216 |     await page.goto('/dashboard/graph/timeline');
  217 |     
  218 |     await page.getByLabel(/Granularity/i).selectOption('hour');
  219 |     await page.waitForTimeout(100);
  220 |     
  221 |     await page.getByLabel(/Granularity/i).selectOption('week');
  222 |     await page.waitForTimeout(100);
  223 |   });
  224 | 
  225 |   test('event type filters work', async ({ page }) => {
  226 |     await page.goto('/dashboard/graph/timeline');
  227 |     
  228 |     // Uncheck relationship type
  229 |     await page.getByLabel(/relationship/i).uncheck();
  230 |     await page.waitForTimeout(200);
  231 |     
  232 |     // Check it again
  233 |     await page.getByLabel(/relationship/i).check();
  234 |     await page.waitForTimeout(200);
  235 |   });
  236 | 
  237 |   test('clicking event shows details', async ({ page }) => {
```