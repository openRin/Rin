<script setup lang="ts">
import type { ImageDisplaySize, MediaVariantDTO } from "@openrin/contracts/lite";
import { computed, onMounted, ref, watch } from "vue";
import { resolveUiImageSource } from "../image-resolver.ts";

const props = withDefaults(
  defineProps<{
    src: string;
    alt?: string;
    size?: ImageDisplaySize;
    sizes?: string;
    variants?: readonly MediaVariantDTO[];
    loading?: "lazy" | "eager";
    decoding?: "async" | "sync" | "auto";
  }>(),
  {
    alt: "",
    size: "md",
    loading: "lazy",
    decoding: "async",
  },
);

const emit = defineEmits<{
  error: [ev: Event];
}>();

const imgRef = ref<HTMLImageElement | null>(null);
const fellBackToOriginal = ref(false);

watch(
  () => [props.src, props.size, props.variants],
  () => {
    fellBackToOriginal.value = false;
  },
);

const resolved = computed(() =>
  resolveUiImageSource(props.src, {
    size: props.size,
    variants: props.variants,
  }),
);

const activeSrc = computed(() =>
  fellBackToOriginal.value ? resolved.value.originalSrc : resolved.value.src,
);

const activeSrcset = computed(() => (fellBackToOriginal.value ? undefined : resolved.value.srcset));

function handleError(ev?: Event) {
  if (!fellBackToOriginal.value && activeSrc.value !== resolved.value.originalSrc) {
    fellBackToOriginal.value = true;
    return;
  }
  if (ev) {
    emit("error", ev);
  }
}

onMounted(() => {
  if (imgRef.value?.complete && imgRef.value.naturalWidth === 0) {
    handleError();
  }
});
</script>

<template>
  <img
    ref="imgRef"
    :src="activeSrc"
    :srcset="activeSrcset"
    :sizes="activeSrcset ? sizes : undefined"
    :alt="alt"
    :loading="loading"
    :decoding="decoding"
    :data-rin-original-src="
      resolved.originalSrc && resolved.originalSrc !== activeSrc
        ? resolved.originalSrc
        : undefined
    "
    @error="handleError"
  />
</template>
