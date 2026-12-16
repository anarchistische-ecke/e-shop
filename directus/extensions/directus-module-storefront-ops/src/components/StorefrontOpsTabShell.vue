<template>
  <section
    class="workspace-shell"
    :class="{ 'detail-open': activeDetailOpen, 'mobile-master-detail': activeTabHasMasterDetail }"
  >
    <aside
      ref="listRegionRef"
      class="workspace-list surface-panel"
      tabindex="-1"
    >
      <slot name="list" />
    </aside>

    <main class="workspace-detail">
      <div v-if="activeTabHasMasterDetail && activeDetailOpen" class="mobile-detail-toolbar">
        <button
          ref="mobileBackButtonRef"
          class="button button-secondary mobile-detail-back"
          type="button"
          @click="closeActiveDetail"
        >
          <v-icon name="arrow_back" aria-hidden="true" />
          <span class="mobile-detail-back-label">К списку</span>
        </button>
        <span>{{ activeTabLabel }}</span>
      </div>
      <slot name="detail" />
    </main>
  </section>
</template>

<script setup>
import { nextTick, ref, watch } from 'vue';

const props = defineProps({
  activeDetailOpen: { type: Boolean, default: false },
  activeTabHasMasterDetail: { type: Boolean, default: false },
  activeTabLabel: { type: String, default: 'Раздел' },
  closeActiveDetail: { type: Function, required: true },
});

const listRegionRef = ref(null);
const mobileBackButtonRef = ref(null);

let listScrollTop = 0;
let listTrigger = null;

watch(() => props.activeDetailOpen, async (open) => {
  const list = listRegionRef.value;
  const workspace = list?.closest('.storefront-ops.workspace');
  const mobile = window.matchMedia('(max-width: 719px), (hover: none) and (pointer: coarse)');
  if (!workspace || !props.activeTabHasMasterDetail || !mobile.matches) return;

  if (open) {
    listScrollTop = workspace.scrollTop;
    listTrigger = list.contains(document.activeElement) ? document.activeElement : null;
  }

  await nextTick();
  if (props.activeDetailOpen !== open || !mobile.matches) return;

  if (open) {
    mobileBackButtonRef.value?.focus({ preventScroll: true });
    workspace.scrollTop = 0;
  } else {
    const target = listTrigger?.getClientRects().length ? listTrigger : list;
    target.focus({ preventScroll: true });
    workspace.scrollTop = listScrollTop;
    listTrigger = null;
  }
});
</script>

<style scoped>
.mobile-detail-back {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 44px;
  width: auto;
  max-width: none;
  min-width: 0;
  flex: 0 0 auto;
  white-space: nowrap;
}

.mobile-detail-back-label {
  display: inline-block;
  white-space: nowrap;
}

</style>
