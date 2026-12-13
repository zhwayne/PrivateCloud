<script setup lang="ts">
import {
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuPortal,
  DropdownMenuRoot,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
  DropdownMenuCheckboxItem,
} from "reka-ui";
import MenuItems from "./MenuItems.vue";
import type { MenuItem, MenuKit } from "@/lib/menu";

defineProps<{ items: MenuItem[]; align?: "start" | "center" | "end" }>();
const emit = defineEmits<{ select: [item: MenuItem] }>();

const kit: MenuKit = {
  Item: DropdownMenuItem,
  CheckboxItem: DropdownMenuCheckboxItem,
  Separator: DropdownMenuSeparator,
  Label: DropdownMenuItem,
  Sub: DropdownMenuSub,
  SubTrigger: DropdownMenuSubTrigger,
  SubContent: DropdownMenuSubContent,
  Portal: DropdownMenuPortal,
  Content: DropdownMenuContent,
};
</script>

<template>
  <DropdownMenuRoot>
    <DropdownMenuTrigger as-child>
      <slot name="trigger" />
    </DropdownMenuTrigger>
    <DropdownMenuPortal>
      <DropdownMenuContent
        :align="align ?? 'end'"
        :side-offset="6"
        class="z-50 min-w-44 max-w-72 overflow-hidden rounded-md border border-line bg-surface p-1 shadow-lg animate-pop-in"
      >
        <MenuItems :items="items" :kit="kit" @select="emit('select', $event)" />
      </DropdownMenuContent>
    </DropdownMenuPortal>
  </DropdownMenuRoot>
</template>
