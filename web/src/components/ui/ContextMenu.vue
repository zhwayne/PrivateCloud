<script setup lang="ts">
import {
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuPortal,
  ContextMenuRoot,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
  ContextMenuCheckboxItem,
} from "reka-ui";
import MenuItems from "./MenuItems.vue";
import type { MenuItem, MenuKit } from "@/lib/menu";

defineProps<{ items: MenuItem[] }>();
const emit = defineEmits<{ select: [item: MenuItem] }>();

const kit: MenuKit = {
  Item: ContextMenuItem,
  CheckboxItem: ContextMenuCheckboxItem,
  Separator: ContextMenuSeparator,
  Label: ContextMenuItem,
  Sub: ContextMenuSub,
  SubTrigger: ContextMenuSubTrigger,
  SubContent: ContextMenuSubContent,
  Portal: ContextMenuPortal,
  Content: ContextMenuContent,
};
</script>

<template>
  <ContextMenuRoot>
    <ContextMenuTrigger as-child>
      <slot />
    </ContextMenuTrigger>
    <ContextMenuPortal>
      <ContextMenuContent
        class="z-50 min-w-44 max-w-72 overflow-hidden rounded-md border border-line bg-surface p-1 shadow-lg animate-pop-in"
      >
        <MenuItems :items="items" :kit="kit" @select="emit('select', $event)" />
      </ContextMenuContent>
    </ContextMenuPortal>
  </ContextMenuRoot>
</template>
