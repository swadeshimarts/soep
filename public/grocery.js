// Grocery Lens wording: the app is written for restaurants, so the words on screen are turned into grocery words as they appear
// (page text, placeholders, titles and the messages that arrive later). Only whole phrases are changed for words that could be part of a
// product name (table, kitchen, food, dish), so "Table salt" or "Dish wash" stay as they are.
(() => {
  // [phrase, replacement]; longer phrases first. Case is kept: "Kitchen in-charge" -> "Packing in-charge", "KITCHEN" -> "PACKING".
  const MAP = [
    // people
    ['table supplier', 'delivery partner'], ['table suppliers', 'delivery partners'], ['restaurant manager', 'store manager'], ['kitchen in-charge', 'packing in-charge'], ['waiter', 'delivery partner'], ['waiters', 'delivery partners'],
    ['guests', 'customers'], ['guest', 'customer'], ['diners', 'customers'], ['diner', 'customer'],
    // the store
    ['restaurants', 'stores'], ['restaurant', 'store'], ['restaurateur', 'store owner'],
    // the catalogue
    ['hide / show dishes', 'Hide / show products'], ['menu items', 'products'], ['menu item', 'product'], ['add menu', 'add products'], ['qr menus', 'QR shops'], ['qr menu', 'QR shop'], ['digital menus', 'online shops'], ['digital menu', 'online shop'], ['customer menu', 'customer shop'], ['the menu', 'the shop'], ['your menu', 'your shop'], ['menu', 'shop'], ['menus', 'shops'],
    ['dishes', 'products'], ['a dish', 'a product'], ['the dish', 'the product'], ['your dish', 'your product'], ['each dish', 'each product'], ['one dish', 'one product'], ['add a dish', 'add a product'], ['choose a dish', 'choose a product'], ['dish photo', 'product photo'], ['dish name', 'product name'], ['dish list', 'product list'], ['dish editor', 'product editor'], ['dish card', 'product card'], ['dish or category', 'product or category'], ['number or dish', 'number or product'], ['tap a dish', 'tap a product'], ['a saved dish', 'a saved product'], ['edit a dish', 'edit a product'], ['of a dish', 'of a product'], ['for a dish', 'for a product'], ['to a dish', 'to a product'], ['any dish', 'any product'],
    // orders in a store
    ['table billing', 'order billing'], ['table orders', 'store orders'], ['table order', 'store order'], ['table bills to collect', 'Bills to collect'], ['table bills', 'bills'], ['table bill', 'bill'], ['table total', 'bill total'], ['table poster designer', 'Counter poster designer'], ['table poster', 'counter poster'], ['table qr codes', 'counter QR codes'], ['table qr', 'counter QR'], ['table number', 'counter number'], ['table numbers', 'counter numbers'], ['number of tables', 'number of counters'], ['your table', 'your counter'], ['the table', 'the counter'], ['at this table', 'at this counter'], ['all tables', 'All counters'], ['each table', 'each counter'], ['every table', 'every counter'], ['delivered to table', 'delivered to the customer'], ['on your table', 'at your door'], ['tables', 'counters'],
    ['kitchen orders (kot)', 'Packing orders (pick list)'], ['kitchen ticket', 'pick list'], ['kitchen order ticket', 'pick list'], ['in the kitchen', 'in packing'], ['to the kitchen', 'to packing'], ['send to kitchen', 'send to packing'], ['the kitchen', 'packing'], ['kitchen', 'packing'], ['kot', 'pick list'],
    ['ready to serve', 'Ready for delivery'], ['ready to deliver', 'Ready for delivery'], ['mark served', 'mark delivered'], ['served', 'delivered'], ['serve', 'deliver'],
    ['food ready', 'Order packed'], ['your food is ready', 'your order is packed'], ['food is ready', 'order is packed'], ['your food is on its way', 'your order is on its way'], ['being prepared', 'being packed'], ['preparing', 'packing'], ['nothing cooking', 'nothing being packed'], ['cooking', 'packing'], ['once the food is served', 'once the order is delivered'], ['the food', 'the order'],
    ['after your meal', 'after your order'], ['meal', 'order'], ['dining', 'shopping'],
  ];
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\\/]/g, '\\$&');
  const RULES = MAP.map(([from, to]) => [new RegExp(`(?<![\\w-])${esc(from)}(?![\\w])`, 'gi'), to]);
  const keepCase = (m, to) => (m === m.toUpperCase() && m.length > 2 ? to.toUpperCase() : m[0] === m[0].toUpperCase() && m[0] !== m[0].toLowerCase() ? to[0].toUpperCase() + to.slice(1) : to);
  const fix = (s) => {
    if (!s || s.length > 4000) return s;
    let o = s.replace(/\bTable (\d+)/g, 'Counter $1').replace(/\btable (\d+)/g, 'counter $1'); // "Table 5" -> "Counter 5"
    for (const [re, to] of RULES) o = o.replace(re, (m) => keepCase(m, to));
    return o;
  };
  const ATTRS = ['placeholder', 'title', 'aria-label', 'alt'];
  const SKIP = /^(SCRIPT|STYLE|TEXTAREA|CODE|PRE|NOSCRIPT|OPTION)$/;
  function node(n) {
    if (n.nodeType === 3) { const p = n.parentNode; if (p && !SKIP.test(p.nodeName)) { const v = fix(n.nodeValue); if (v !== n.nodeValue) n.nodeValue = v; } return; }
    if (n.nodeType !== 1 || SKIP.test(n.nodeName)) return;
    if (n.hasAttribute('data-grocery')) { n.hidden = false; n.querySelectorAll('[disabled]').forEach((x) => { x.disabled = false; }); } // parts of a page that only the grocery store has
    for (const a of ATTRS) { const v = n.getAttribute(a); if (v) { const w = fix(v); if (w !== v) n.setAttribute(a, w); } }
    if (n.nodeName === 'OPTION') { const v = fix(n.textContent); if (v !== n.textContent && n.childNodes.length === 1) n.firstChild.nodeValue = v; }
    for (let c = n.firstChild; c; c = c.nextSibling) node(c);
  }
  const go = () => { node(document.body); if (document.title) { const t = fix(document.title); if (t !== document.title) document.title = t; } };
  new MutationObserver((list) => {
    for (const m of list) {
      if (m.type === 'childList') m.addedNodes.forEach(node);
      else if (m.type === 'characterData') node(m.target);
      else if (m.type === 'attributes') node(m.target);
    }
  }).observe(document.documentElement, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ATTRS });
  document.readyState === 'loading' ? document.addEventListener('DOMContentLoaded', go) : go();
})();
