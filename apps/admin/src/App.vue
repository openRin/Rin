<template>
  <RouterView v-slot="{ Component }">
    <Transition name="rin-page" mode="out-in">
      <component :is="Component" />
    </Transition>
  </RouterView>
</template>

<style>
.rin-page-enter-active,
.rin-page-leave-active {
  transition:
    opacity 150ms cubic-bezier(0.22, 1, 0.36, 1),
    transform 150ms cubic-bezier(0.22, 1, 0.36, 1);
}

.rin-page-enter-from {
  opacity: 0;
  transform: translateY(4px);
}

.rin-page-leave-to {
  opacity: 0;
  transform: translateY(-2px);
}

@media (prefers-reduced-motion: reduce) {
  .rin-page-enter-active,
  .rin-page-leave-active {
    transition: none;
  }
}
</style>
