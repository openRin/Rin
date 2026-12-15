<script setup lang="ts">
import { RinButton } from "@rin/ui";
import { Moon, Sun } from "lucide-vue-next";
import { onMounted, ref } from "vue";

const props = withDefaults(
  defineProps<{
    lightLabel?: string;
    darkLabel?: string;
  }>(),
  {
    lightLabel: "Light mode",
    darkLabel: "Dark mode",
  },
);

const isDark = ref(false);

onMounted(() => {
  isDark.value = document.documentElement.classList.contains("dark");
});

function toggleTheme() {
  isDark.value = !isDark.value;
  document.documentElement.classList.toggle("dark", isDark.value);
  try {
    localStorage.setItem("rin-theme-mode", isDark.value ? "dark" : "light");
  } catch {
    // Ignore storage restriction
  }
}
</script>

<template>
  <RinButton
    variant="ghost"
    size="sm"
    :aria-label="isDark ? props.lightLabel : props.darkLabel"
    :title="isDark ? props.lightLabel : props.darkLabel"
    @click="toggleTheme"
  >
    <Sun v-if="isDark" class="w-4 h-4" />
    <Moon v-else class="w-4 h-4" />
  </RinButton>
</template>
