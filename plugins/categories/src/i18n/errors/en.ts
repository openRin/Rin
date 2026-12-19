export const categoriesServerErrors = {
  "categories.invalidId": "Invalid category ID.",
  "categories.invalidPayload": "Invalid category payload.",
  "categories.invalidSlug": "Category slug must contain letters or numbers.",
  "categories.notFound": "Category not found.",
  "categories.parentNotFound": "Parent category not found.",
  "categories.slugExists": 'Category slug "{{slug}}" already exists.',
  "categories.cycleDetected": "Cannot move a category under itself or its own descendant.",
  "categories.insufficientPermission": "Insufficient permissions to view categories.",
} as const;
