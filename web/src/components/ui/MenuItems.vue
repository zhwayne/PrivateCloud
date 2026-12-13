<script setup lang="ts">
import { ChevronRight } from "@lucide/vue";
import type { MenuItem, MenuKit } from "@/lib/menu";
import { cn } from "@/lib/cn";

defineProps<{ items: MenuItem[]; kit: MenuKit }>();
const emit = defineEmits<{ select: [item: MenuItem] }>();

const itemClass =
  "flex w-full cursor-default items-center gap-2 rounded-sm px-2 py-1.5 text-[13px] text-fg outline-none select-none data-[highlighted]:bg-surface-2 data-[disabled]:pointer-events-none data-[disabled]:opacity-45 [&>svg]:size-4 [&>svg]:shrink-0 [&>svg]:text-fg-subtle";

const panelClass =
  "z-50 min-w-44 max-w-72 overflow-hidden rounded-md border border-line bg-surface p-1 shadow-lg animate-pop-in";
</script>

<template>
  <template v-for="item in items" :key="item.key">
    <component
      :is="kit.Separator"
      v-if="item.separator"
      class="my-1 h-px bg-line"
    />
    <component :is="kit.Sub" v-else-if="item.children?.length">
      <component
        :is="kit.SubTrigger"
        :class="cn(itemClass, 'data-[state=open]:bg-surface-2')"
      >
        <component :is="item.icon" v-if="item.icon" />
        <span class="flex-1 truncate">{{ item.label }}</span>
        <ChevronRight class="ml-auto" />
      </component>
      <component :is="kit.Portal">
        <component
          :is="kit.SubContent"
          :side-offset="6"
          align="start"
          :class="panelClass"
        >
          <MenuItems
            :items="item.children"
            :kit="kit"
            @select="emit('select', $event)"
          />
        </component>
      </component>
    </component>
    <component
      :is="kit.CheckboxItem"
      v-else-if="item.checked !== undefined"
      :model-value="item.checked"
      :disabled="item.disabled"
      :class="cn(itemClass, item.danger && 'text-danger')"
      @select="emit('select', item)"
    >
      <span class="flex-1 truncate">{{ item.label }}</span>
      <span
        class="size-1.5 rounded-full"
        :class="item.checked ? 'bg-accent' : 'bg-transparent'"
      />
    </component>
    <component
      :is="kit.Item"
      v-else
      :disabled="item.disabled"
      :class="cn(itemClass, item.danger && 'text-danger [&>svg]:!text-danger')"
      @select="emit('select', item)"
    >
      <component :is="item.icon" v-if="item.icon" />
      <span class="flex-1 truncate">{{ item.label }}</span>
      <span v-if="item.shortcut" class="ml-4 text-[11px] text-fg-subtle">{{
        item.shortcut
      }}</span>
    </component>
  </template>
</template>
