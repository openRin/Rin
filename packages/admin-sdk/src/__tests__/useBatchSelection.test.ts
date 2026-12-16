import { describe, expect, test } from "bun:test";
import { nextTick, ref } from "vue";
import { useBatchSelection } from "../composables/useBatchSelection.ts";

interface DummyItem {
  id: number;
  label: string;
}

describe("useBatchSelection", () => {
  test("starts in non-selecting mode and toggles progressively", () => {
    const items = ref<DummyItem[]>([
      { id: 1, label: "a" },
      { id: 2, label: "b" },
      { id: 3, label: "c" },
    ]);
    const batch = useBatchSelection(items);

    expect(batch.selecting.value).toBe(false);
    expect(batch.selectedCount.value).toBe(0);

    batch.enterSelection();
    expect(batch.selecting.value).toBe(true);

    batch.toggleItem(2);
    expect(batch.isSelected(2)).toBe(true);
    expect(batch.selectedCount.value).toBe(1);
    expect(batch.someSelected.value).toBe(true);
    expect(batch.allSelected.value).toBe(false);

    batch.exitSelection();
    expect(batch.selecting.value).toBe(false);
    expect(batch.selectedCount.value).toBe(0);
  });

  test("supports Shift-click forward and backward range selection", () => {
    const items = ref<DummyItem[]>([
      { id: 10, label: "1" },
      { id: 20, label: "2" },
      { id: 30, label: "3" },
      { id: 40, label: "4" },
    ]);
    const batch = useBatchSelection(items);
    batch.enterSelection();

    batch.toggleItem(20, true);
    batch.toggleItem(40, true, { shiftKey: true } as MouseEvent);
    expect([...batch.selectedIds.value]).toEqual([20, 30, 40]);

    // Backward range uncheck
    batch.toggleItem(30, false, { shiftKey: true } as MouseEvent);
    expect([...batch.selectedIds.value]).toEqual([20]);
  });

  test("toggleAll selects and clears all visible items", () => {
    const items = ref<DummyItem[]>([
      { id: 1, label: "a" },
      { id: 2, label: "b" },
    ]);
    const batch = useBatchSelection(items);

    batch.toggleAll();
    expect(batch.selecting.value).toBe(true);
    expect(batch.allSelected.value).toBe(true);
    expect(batch.selectedCount.value).toBe(2);

    batch.toggleAll();
    expect(batch.allSelected.value).toBe(false);
    expect(batch.selectedCount.value).toBe(0);
  });

  test("handleItemClick ignores interactive child elements", () => {
    const items = ref<DummyItem[]>([{ id: 1, label: "a" }]);
    const batch = useBatchSelection(items);
    batch.enterSelection();

    const fakeButton = { closest: () => ({}) } as unknown as Element;
    batch.handleItemClick(1, { target: fakeButton } as unknown as MouseEvent);
    expect(batch.selectedCount.value).toBe(0);

    const fakeCard = { closest: () => null } as unknown as Element;
    batch.handleItemClick(1, { target: fakeCard, shiftKey: false } as unknown as MouseEvent);
    expect(batch.isSelected(1)).toBe(true);
  });

  test("auto-prunes removed items and exits when list becomes empty", async () => {
    const items = ref<DummyItem[]>([
      { id: 1, label: "a" },
      { id: 2, label: "b" },
    ]);
    const batch = useBatchSelection(items);
    batch.enterSelection();
    batch.toggleItem(1, true);
    batch.toggleItem(2, true);

    items.value = [{ id: 2, label: "b" }];
    await nextTick();
    expect([...batch.selectedIds.value]).toEqual([2]);

    items.value = [];
    await nextTick();
    expect(batch.selecting.value).toBe(false);
    expect(batch.selectedCount.value).toBe(0);
  });
});
