<script setup lang="ts">
/** 单输入框对话框：新建文件夹、冲突改名等只需要一个名称的场景。 */
import { ref, watch } from "vue";
import Dialog from "./Dialog.vue";
import Button from "./Button.vue";
import Input from "./Input.vue";

const props = withDefaults(
  defineProps<{
    open: boolean;
    title: string;
    description?: string;
    label?: string;
    initial?: string;
    placeholder?: string;
    confirmLabel?: string;
    busy?: boolean;
    error?: string;
  }>(),
  {
    description: undefined,
    label: "名称",
    initial: "",
    placeholder: "",
    confirmLabel: "确定",
    busy: false,
    error: "",
  },
);

const emit = defineEmits<{
  "update:open": [value: boolean];
  submit: [value: string];
}>();

const value = ref(props.initial);

watch(
  () => [props.open, props.initial] as const,
  ([open]) => {
    if (open) value.value = props.initial;
  },
  { immediate: true },
);

function submit() {
  const name = value.value.trim();
  if (name) emit("submit", name);
}
</script>

<template>
  <Dialog
    :open="open"
    :title="title"
    :description="description"
    size="sm"
    @update:open="emit('update:open', $event)"
  >
    <form class="space-y-2" @submit.prevent="submit">
      <p class="text-xs text-fg-muted">{{ label }}</p>
      <Input
        v-model="value"
        :placeholder="placeholder"
        :invalid="!!error"
        :aria-label="label"
        autofocus
      />
      <p v-if="error" class="text-xs text-danger" role="alert">{{ error }}</p>
      <div class="flex justify-end gap-2 pt-2">
        <Button @click="emit('update:open', false)">取消</Button>
        <Button
          type="submit"
          variant="primary"
          :loading="busy"
          :disabled="!value.trim()"
        >
          {{ confirmLabel }}
        </Button>
      </div>
    </form>
  </Dialog>
</template>
