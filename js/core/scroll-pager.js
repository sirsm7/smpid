function clearNodeChildren(node) {
  if (!node) {
    return;
  }
  while (node.firstChild) {
    node.removeChild(node.firstChild);
  }
}

function findScrollParent(element) {
  let current = element ? element.parentElement : null;
  while (current && current !== document.body && current !== document.documentElement) {
    const style = window.getComputedStyle(current);
    const overflowY = style ? style.overflowY : "";
    if (overflowY === "auto" || overflowY === "scroll" || overflowY === "overlay") {
      return current;
    }
    current = current.parentElement;
  }
  return null;
}

function createIconElement(iconClass) {
  const icon = document.createElement("i");
  icon.className = iconClass;
  return icon;
}

export function createScrollPager(options = {}) {
  const container = options.container;
  if (!container) {
    return {
      appendNext: () => 0,
      reset: () => {},
      destroy: () => {},
      getRenderedCount: () => 0,
      getTotalCount: () => 0
    };
  }

  if (
    container.__scrollPagerInstance &&
    typeof container.__scrollPagerInstance.destroy === "function"
  ) {
    container.__scrollPagerInstance.destroy();
  }

  const items = Array.isArray(options.items) ? options.items : [];
  const renderItem = typeof options.renderItem === "function" ? options.renderItem : null;
  const pageSize =
    typeof options.pageSize === "number" && options.pageSize > 0
      ? Math.floor(options.pageSize)
      : 50;
  const mode = options.mode === "grid" ? "grid" : "table";
  const colSpan =
    typeof options.colSpan === "number" && options.colSpan > 0 ? Math.floor(options.colSpan) : 1;
  const itemLabel =
    typeof options.itemLabel === "string" && options.itemLabel.trim()
      ? options.itemLabel.trim()
      : "rekod";
  const emptyText =
    typeof options.emptyText === "string" && options.emptyText.trim()
      ? options.emptyText.trim()
      : "Tiada rekod ditemui.";
  const emptyNode = options.emptyNode instanceof Node ? options.emptyNode : null;
  const onPageRendered =
    typeof options.onPageRendered === "function" ? options.onPageRendered : null;

  let renderedCount = 0;
  let observer = null;
  let sentinelEl = null;
  let isDestroyed = false;
  let isAppending = false;
  let scrollRafId = null;

  const scrollRoot = findScrollParent(container);

  function cleanupListeners() {
    if (observer) {
      observer.disconnect();
      observer = null;
    }
    if (scrollRoot) {
      scrollRoot.removeEventListener("scroll", handleScrollFallback);
    }
    window.removeEventListener("scroll", handleScrollFallback);
    window.removeEventListener("resize", handleScrollFallback);
    if (scrollRafId !== null) {
      window.cancelAnimationFrame(scrollRafId);
      scrollRafId = null;
    }
  }

  function removeSentinel() {
    if (sentinelEl && sentinelEl.parentNode === container) {
      container.removeChild(sentinelEl);
    }
    sentinelEl = null;
  }

  function buildSentinelContent(targetEl) {
    clearNodeChildren(targetEl);

    const remaining = items.length - renderedCount;
    const nextBatch = Math.min(pageSize, remaining);

    const wrapper = document.createElement("div");
    wrapper.className =
      "flex flex-col sm:flex-row items-center justify-between gap-2 text-xs font-bold";

    const infoSpan = document.createElement("span");
    infoSpan.className = "flex items-center gap-1.5 text-center sm:text-left";

    if (remaining > 0) {
      infoSpan.appendChild(createIconElement("fas fa-angles-down text-amber-600 text-sm"));
      infoSpan.appendChild(document.createTextNode("Memaparkan "));
      const boldRendered = document.createElement("strong");
      boldRendered.textContent = String(renderedCount);
      infoSpan.appendChild(boldRendered);
      infoSpan.appendChild(document.createTextNode(" daripada "));
      const boldTotal = document.createElement("strong");
      boldTotal.textContent = String(items.length);
      infoSpan.appendChild(boldTotal);
      infoSpan.appendChild(
        document.createTextNode(
          ` ${itemLabel} — Tatal ke bawah untuk muatkan ${nextBatch} seterusnya`
        )
      );

      const loadMoreBtn = document.createElement("button");
      loadMoreBtn.type = "button";
      loadMoreBtn.className =
        "min-h-[36px] px-3.5 py-1.5 rounded-full bg-amber-600 hover:bg-amber-700 text-white text-[10px] font-black uppercase tracking-wider shadow-sm transition shrink-0 flex items-center gap-1.5";
      loadMoreBtn.appendChild(createIconElement("fas fa-plus-circle"));
      loadMoreBtn.appendChild(document.createTextNode(`Muatkan ${nextBatch} Lagi`));
      loadMoreBtn.addEventListener("click", () => {
        appendNext();
      });

      wrapper.appendChild(infoSpan);
      wrapper.appendChild(loadMoreBtn);
    } else {
      infoSpan.appendChild(createIconElement("fas fa-check-circle text-emerald-600 text-sm"));
      infoSpan.appendChild(
        document.createTextNode(`Kesemua ${items.length} ${itemLabel} telah dipaparkan.`)
      );
      wrapper.appendChild(infoSpan);
    }

    targetEl.appendChild(wrapper);
  }

  function ensureSentinel() {
    if (items.length <= pageSize) {
      removeSentinel();
      return;
    }

    const remaining = items.length - renderedCount;
    const toneClass =
      remaining > 0
        ? "bg-amber-50/90 border-amber-200 text-amber-800"
        : "bg-slate-50 border-slate-200 text-slate-500";

    if (!sentinelEl) {
      if (mode === "table") {
        const tr = document.createElement("tr");
        const td = document.createElement("td");
        td.colSpan = colSpan;
        td.className = `p-3 px-6 border-t-2 ${toneClass}`;
        tr.appendChild(td);
        sentinelEl = tr;
      } else {
        const div = document.createElement("div");
        div.className = `col-span-full p-3.5 px-5 rounded-2xl border-2 ${toneClass}`;
        sentinelEl = div;
      }
    } else if (mode === "table") {
      const td = sentinelEl.firstElementChild;
      if (td) {
        td.className = `p-3 px-6 border-t-2 ${toneClass}`;
      }
    } else {
      sentinelEl.className = `col-span-full p-3.5 px-5 rounded-2xl border-2 ${toneClass}`;
    }

    const contentHost = mode === "table" ? sentinelEl.firstElementChild : sentinelEl;
    buildSentinelContent(contentHost);
    container.appendChild(sentinelEl);
  }

  function isSentinelNearViewport() {
    if (!sentinelEl || !sentinelEl.isConnected) {
      return false;
    }
    const rect = sentinelEl.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) {
      return false;
    }
    if (scrollRoot) {
      const rootRect = scrollRoot.getBoundingClientRect();
      return rect.top <= rootRect.bottom + 160;
    }
    const viewportHeight = window.innerHeight || document.documentElement.clientHeight || 0;
    return rect.top <= viewportHeight + 160;
  }

  function handleScrollFallback() {
    if (isDestroyed || renderedCount >= items.length || scrollRafId !== null) {
      return;
    }
    scrollRafId = window.requestAnimationFrame(() => {
      scrollRafId = null;
      if (!isDestroyed && renderedCount < items.length && isSentinelNearViewport()) {
        appendNext();
      }
    });
  }

  function bindObservers() {
    cleanupListeners();
    if (isDestroyed || renderedCount >= items.length || !sentinelEl) {
      return;
    }

    if (typeof window !== "undefined" && "IntersectionObserver" in window) {
      observer = new window.IntersectionObserver(
        (entries) => {
          for (let i = 0; i < entries.length; i += 1) {
            if (entries[i].isIntersecting) {
              appendNext();
              break;
            }
          }
        },
        {
          root: scrollRoot || null,
          rootMargin: "160px 0px 160px 0px",
          threshold: 0.01
        }
      );
      observer.observe(sentinelEl);
    }

    if (scrollRoot) {
      scrollRoot.addEventListener("scroll", handleScrollFallback, { passive: true });
    }
    window.addEventListener("scroll", handleScrollFallback, { passive: true });
    window.addEventListener("resize", handleScrollFallback, { passive: true });
  }

  function renderEmptyState() {
    clearNodeChildren(container);
    if (emptyNode) {
      container.appendChild(emptyNode);
      return;
    }
    if (mode === "table") {
      const tr = document.createElement("tr");
      const td = document.createElement("td");
      td.colSpan = colSpan;
      td.className = "p-10 text-center text-slate-400 font-medium italic";
      td.textContent = emptyText;
      tr.appendChild(td);
      container.appendChild(tr);
    } else {
      const div = document.createElement("div");
      div.className = "col-span-full py-12 text-center text-slate-400 font-medium italic";
      div.textContent = emptyText;
      container.appendChild(div);
    }
  }

  function appendNext() {
    if (isDestroyed || isAppending || !renderItem || renderedCount >= items.length) {
      return 0;
    }

    isAppending = true;
    const startIndex = renderedCount;
    const endIndex = Math.min(startIndex + pageSize, items.length);
    const fragment = document.createDocumentFragment();
    const pageItems = [];

    for (let i = startIndex; i < endIndex; i += 1) {
      const item = items[i];
      const renderedNode = renderItem(item, i);
      if (renderedNode instanceof Node) {
        fragment.appendChild(renderedNode);
        pageItems.push(item);
      }
    }

    if (sentinelEl && sentinelEl.parentNode === container) {
      container.insertBefore(fragment, sentinelEl);
    } else {
      container.appendChild(fragment);
    }

    renderedCount = endIndex;
    ensureSentinel();

    if (renderedCount >= items.length) {
      cleanupListeners();
    } else if (observer && sentinelEl) {
      observer.unobserve(sentinelEl);
      observer.observe(sentinelEl);
    }

    if (onPageRendered) {
      onPageRendered({
        renderedCount,
        totalCount: items.length,
        pageItems,
        startIndex,
        endIndex
      });
    }

    isAppending = false;
    return pageItems.length;
  }

  function reset() {
    if (isDestroyed) {
      return;
    }
    cleanupListeners();
    removeSentinel();
    clearNodeChildren(container);
    renderedCount = 0;

    if (items.length === 0) {
      renderEmptyState();
      return;
    }

    appendNext();
    if (renderedCount < items.length) {
      bindObservers();
    }
  }

  function destroy() {
    isDestroyed = true;
    cleanupListeners();
    removeSentinel();
    if (container.__scrollPagerInstance === instance) {
      delete container.__scrollPagerInstance;
    }
  }

  const instance = {
    appendNext,
    reset,
    destroy,
    getRenderedCount: () => renderedCount,
    getTotalCount: () => items.length
  };

  container.__scrollPagerInstance = instance;
  reset();

  return instance;
}