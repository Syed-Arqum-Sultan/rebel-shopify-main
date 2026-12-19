// @ts-nocheck
/**
 * OPTICA cart bundle integrity
 * ----------------------------
 * A frame and its lens add-on are two cart lines, but the cart drawer and cart
 * page show them as one row (see snippets/cart-products.liquid). This keeps the
 * two lines together:
 *   - removing the frame also removes its lens, in one request,
 *   - changing the frame's quantity changes the lens quantity to match.
 *
 * We patch `cart-items-component.updateQuantity` once the custom element is
 * defined, so we layer on top of Horizon's component without forking its
 * request flow. Horizon's own remove animation still runs, because
 * `onLineItemRemove` calls `updateQuantity` with quantity 0.
 *
 * Pairing convention (see blocks/atelier-lens-select.liquid and
 * snippets/optica-cart-pairs.liquid):
 *   - The add-on line carries `Linked frame variant: <frame variant id>`.
 *   - Lines added together share `_Bundle id`.
 *   - The frame row exposes `data-optica-paired-addon-key` when it has a lens.
 */

(function () {
  const PAIRED_KEY_ATTR = 'data-optica-paired-addon-key';

  function cartRoot() {
    return (window.Shopify && window.Shopify.routes && window.Shopify.routes.root) || '/';
  }

  function prop(item, name) {
    const value = item && item.properties ? item.properties[name] : '';
    return value == null ? '' : String(value).trim();
  }

  /**
   * Keys of the lens add-on lines that sit under a frame. Same rules as
   * snippets/optica-cart-pairs.liquid, so the counts agree.
   */
  function pairedAddonKeys(cart) {
    const claimed = new Set();
    const items = (cart && cart.items) || [];
    for (const frame of items) {
      if (prop(frame, 'Linked frame variant')) continue;
      const frameBundle = prop(frame, '_Bundle id');
      const frameVariant = String(frame.variant_id);
      for (const addon of items) {
        const linked = prop(addon, 'Linked frame variant');
        if (!linked || claimed.has(addon.key)) continue;
        const addonBundle = prop(addon, '_Bundle id');
        const match = frameBundle ? addonBundle === frameBundle : !addonBundle && linked === frameVariant;
        if (match) {
          claimed.add(addon.key);
          break;
        }
      }
    }
    return claimed;
  }

  function computeDisplayCount(cart) {
    const claimed = pairedAddonKeys(cart);
    let count = Number((cart && cart.item_count) || 0);
    for (const item of (cart && cart.items) || []) {
      if (claimed.has(item.key)) count -= Number(item.quantity || 0);
    }
    return count < 0 ? 0 : count;
  }

  window.opticaCartDisplayCount = computeDisplayCount;

  function sectionIdsFor(component) {
    const ids = new Set();
    if (component.dataset.sectionId) ids.add(component.dataset.sectionId);
    document.querySelectorAll('cart-items-component').forEach((el) => {
      if (el instanceof HTMLElement && el.dataset.sectionId) ids.add(el.dataset.sectionId);
    });
    return Array.from(ids);
  }

  /** One /cart/update.js that sets the frame and its lens to the same quantity. */
  async function setBundleQuantity(component, frameKey, addonKey, quantity) {
    const response = await fetch(`${cartRoot()}cart/update.js`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        updates: { [frameKey]: quantity, [addonKey]: quantity },
        sections: sectionIdsFor(component).join(','),
        sections_url: window.location.pathname,
      }),
    });
    const cart = await response.json();
    if (!response.ok || cart.status) {
      throw new Error(cart && cart.description ? cart.description : 'Cart update failed');
    }
    return cart;
  }

  /**
   * cart-items-component morphs from `sections` for any cart:update that it
   * did not send itself, and re-renders itself when `sections` is missing.
   */
  function dispatchCartUpdate(cart, sections) {
    document.dispatchEvent(
      new CustomEvent('cart:update', {
        bubbles: true,
        detail: {
          resource: cart,
          sourceId: 'optica-cart-bundle',
          data: {
            source: 'optica-cart-bundle',
            itemCount: computeDisplayCount(cart),
            sections: sections || {},
          },
        },
      })
    );
  }

  function findRow(component, line) {
    if (typeof component.getRowForLine === 'function') return component.getRowForLine(line);
    const rows = (component.refs && component.refs.cartItemRows) || [];
    return rows.find((row) => row.dataset.line === String(line));
  }

  customElements.whenDefined('cart-items-component').then(() => {
    const ctor = customElements.get('cart-items-component');
    if (!ctor || !ctor.prototype || typeof ctor.prototype.updateQuantity !== 'function') return;
    if (ctor.prototype.__opticaBundlePatched) return;
    ctor.prototype.__opticaBundlePatched = true;

    const originalUpdateQuantity = ctor.prototype.updateQuantity;

    ctor.prototype.updateQuantity = function (config) {
      const line = config && config.line;
      const row = line ? findRow(this, line) : null;
      const frameKey = row && row.dataset ? row.dataset.key : null;
      const addonKey = row && row.getAttribute ? row.getAttribute(PAIRED_KEY_ATTR) : null;

      // Not a frame with a lens under it: Horizon's normal flow.
      if (!frameKey || !addonKey) {
        return originalUpdateQuantity.call(this, config);
      }

      const quantity = Math.max(0, Number(config.quantity) || 0);
      this.classList.add('cart-items-disabled');

      setBundleQuantity(this, frameKey, addonKey, quantity)
        .then((cart) => dispatchCartUpdate(cart, cart.sections))
        .catch((error) => {
          console.error('[optica-cart-bundle]', error);
          // Show the cart as it really is now, whatever happened.
          return fetch(`${cartRoot()}cart.js`, { headers: { Accept: 'application/json' } })
            .then((res) => res.json())
            .then((cart) => dispatchCartUpdate(cart, null))
            .catch(() => {});
        })
        .finally(() => {
          this.classList.remove('cart-items-disabled');
        });
    };
  });
})();
