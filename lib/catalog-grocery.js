// The Grocery Lens starter library: common grocery products in ready-made categories, with a picture tile each, so a new store can pick its
// products instead of typing them (the same hidden "system" store that Food Lens uses for dishes, here holding groceries).
// Each product: [name, price, pack weight, emoji, brand, per] where brand is X when there is none, and `per` ('kg' or 'l') adds the weight
// options a customer can choose (250 g / 500 g / 1 kg / 2 kg, or 250 ml / 500 ml / 1 L) priced in proportion.
const fs = require('fs');
const path = require('path');
const { cols, nextId } = require('./db');
const { UPLOAD_DIR } = require('./config');

const SLUG = 'grocery-lens-library', NAME = 'Grocery Lens Library';
const X = 'X';
const CATALOG = {
  'Fruits': [['Apple Shimla', 180, '1 kg', '🍎', X, 'kg'], ['Banana Robusta', 60, '1 dozen', '🍌', X], ['Orange Nagpur', 90, '1 kg', '🍊', X, 'kg'], ['Pomegranate', 140, '1 kg', '🍎', X, 'kg'], ['Grapes Green', 110, '500 g', '🍇', X], ['Mango Alphonso', 320, '1 kg', '🥭', X, 'kg'], ['Papaya', 45, '1 pc', '🍈', X], ['Watermelon', 70, '1 pc', '🍉', X], ['Pineapple', 60, '1 pc', '🍍', X], ['Guava', 80, '1 kg', '🍐', X, 'kg']],
  'Vegetables': [['Tomato', 40, '1 kg', '🍅', X, 'kg'], ['Onion', 34, '1 kg', '🧅', X, 'kg'], ['Potato', 38, '1 kg', '🥔', X, 'kg'], ['Carrot Ooty', 60, '1 kg', '🥕', X, 'kg'], ['Green Chilli', 80, '250 g', '🌶️', X], ['Cauliflower', 40, '1 pc', '🥦', X], ['Cabbage', 35, '1 pc', '🥬', X], ['Brinjal', 50, '1 kg', '🍆', X, 'kg'], ['Ladies Finger', 60, '500 g', '🥒', X], ['Cucumber', 40, '1 kg', '🥒', X, 'kg'], ['Capsicum', 80, '500 g', '🫑', X], ['Sweet Corn', 25, '1 pc', '🌽', X], ['Ginger', 40, '100 g', '🫚', X], ['Garlic', 30, '100 g', '🧄', X], ['Lemon', 10, '4 pcs', '🍋', X]],
  'Leafy Greens & Herbs': [['Spinach', 20, '1 bunch', '🥬', X], ['Coriander Leaves', 15, '1 bunch', '🌿', X], ['Mint Leaves', 15, '1 bunch', '🌿', X], ['Curry Leaves', 10, '1 bunch', '🌿', X], ['Fenugreek Leaves', 20, '1 bunch', '🥬', X], ['Spring Onion', 25, '1 bunch', '🧅', X]],
  'Dairy & Eggs': [['Toned Milk', 56, '1 L', '🥛', 'Aavin'], ['Curd', 35, '500 g', '🥛', 'Amul'], ['Paneer', 90, '200 g', '🧀', 'Amul'], ['Butter', 58, '100 g', '🧈', 'Amul'], ['Cheese Slices', 140, '200 g', '🧀', 'Amul'], ['Farm Eggs', 84, '12 pcs', '🥚', X], ['Fresh Cream', 60, '200 ml', '🥛', 'Amul'], ['Buttermilk', 15, '200 ml', '🥛', 'Aavin']],
  'Bakery': [['Brown Bread', 45, '400 g', '🍞', 'Britannia'], ['Milk Bread', 40, '400 g', '🍞', 'Modern'], ['Burger Buns', 30, '4 pcs', '🥯', X], ['Tea Rusk', 35, '200 g', '🥖', X], ['Plum Cake', 60, '1 pc', '🍰', X], ['Croissant', 45, '1 pc', '🥐', X]],
  'Rice, Atta & Dals': [['Basmati Rice', 560, '5 kg', '🍚', 'India Gate'], ['Sona Masoori Rice', 420, '5 kg', '🍚', X], ['Wheat Atta', 245, '5 kg', '🌾', 'Aashirvaad'], ['Toor Dal', 160, '1 kg', '🫘', X, 'kg'], ['Moong Dal', 140, '1 kg', '🫘', X, 'kg'], ['Urad Dal', 150, '1 kg', '🫘', X, 'kg'], ['Chana Dal', 110, '1 kg', '🫘', X, 'kg'], ['Poha', 60, '500 g', '🍚', X], ['Rava', 45, '500 g', '🌾', X], ['Sugar', 48, '1 kg', '🧂', X, 'kg'], ['Salt', 25, '1 kg', '🧂', 'Tata'], ['Jaggery', 70, '500 g', '🍯', X]],
  'Oils & Ghee': [['Sunflower Oil', 135, '1 L', '🫒', 'Fortune', 'l'], ['Groundnut Oil', 190, '1 L', '🥜', X, 'l'], ['Coconut Oil', 220, '500 ml', '🥥', 'Parachute'], ['Gingelly Oil', 260, '500 ml', '🫒', X], ['Ghee', 330, '500 ml', '🧈', 'Aavin']],
  'Spices & Masalas': [['Turmeric Powder', 40, '100 g', '🟡', X], ['Red Chilli Powder', 70, '200 g', '🌶️', X], ['Coriander Powder', 50, '200 g', '🌿', X], ['Garam Masala', 60, '100 g', '🧂', 'Everest'], ['Cumin Seeds', 90, '100 g', '🌱', X], ['Mustard Seeds', 30, '100 g', '🌱', X], ['Black Pepper', 120, '100 g', '⚫', X], ['Tea Powder', 120, '250 g', '🍵', 'Tata Tea'], ['Instant Coffee', 235, '100 g', '☕', 'Bru']],
  'Snacks & Biscuits': [['Marie Biscuits', 30, '250 g', '🍪', 'Britannia'], ['Good Day Biscuits', 35, '200 g', '🍪', 'Britannia'], ['Potato Chips', 40, '90 g', '🥔', 'Lays'], ['Namkeen Mixture', 60, '200 g', '🥨', X], ['Roasted Peanuts', 40, '200 g', '🥜', X], ['Cashew Nuts', 260, '250 g', '🥜', X], ['Almonds', 290, '250 g', '🌰', X], ['Dates', 120, '250 g', '🌴', X], ['Chocolate Bar', 40, '1 pc', '🍫', 'Cadbury']],
  'Beverages': [['Orange Juice', 110, '1 L', '🧃', 'Real'], ['Cola', 40, '750 ml', '🥤', X], ['Soda', 20, '600 ml', '🥤', X], ['Mineral Water', 20, '1 L', '💧', 'Bisleri'], ['Green Tea', 150, '25 bags', '🍵', X], ['Tender Coconut Water', 40, '200 ml', '🥥', X], ['Lemon Squash', 95, '700 ml', '🍋', X]],
  'Packaged & Ready Foods': [['Frozen Green Peas', 80, '500 g', '🫛', X], ['Instant Noodles', 15, '70 g', '🍜', 'Maggi'], ['Pasta', 70, '200 g', '🍝', X], ['Tomato Ketchup', 90, '500 g', '🍅', 'Kissan'], ['Mixed Fruit Jam', 120, '500 g', '🍓', 'Kissan'], ['Honey', 180, '250 g', '🍯', 'Dabur'], ['Peanut Butter', 220, '340 g', '🥜', X]],
  'Household': [['Dish Wash Liquid', 99, '500 ml', '🧴', 'Vim'], ['Floor Cleaner', 150, '1 L', '🧴', 'Lizol'], ['Detergent Powder', 120, '1 kg', '🧺', 'Surf Excel'], ['Tissue Rolls', 60, '2 pcs', '🧻', X], ['Garbage Bags', 80, '30 pcs', '🗑️', X], ['Toilet Cleaner', 99, '500 ml', '🧴', 'Harpic'], ['Matchbox', 10, '1 pc', '🔥', X], ['Agarbatti', 50, '1 pack', '🪔', X]],
  'Personal Care': [['Bathing Soap', 38, '1 pc', '🧼', 'Dove'], ['Shampoo', 120, '180 ml', '🧴', X], ['Toothpaste', 95, '150 g', '🪥', 'Colgate'], ['Toothbrush', 40, '1 pc', '🪥', X], ['Hair Oil', 110, '200 ml', '🧴', X], ['Face Wash', 150, '100 ml', '🧴', X], ['Hand Wash', 99, '250 ml', '🧼', X], ['Deodorant', 180, '150 ml', '🧴', X]],
};
// a picture tile for each category's colours, with the product's emoji in the middle
const TINT = { 'Fruits': ['#ffe1e1', '#ffb3b3'], 'Vegetables': ['#e1f7e4', '#a8e6b3'], 'Leafy Greens & Herbs': ['#dcf5da', '#8fd89a'], 'Dairy & Eggs': ['#e6f0ff', '#b9d3ff'], 'Bakery': ['#fdf0d9', '#f5cf93'], 'Rice, Atta & Dals': ['#f6efdc', '#e6d3a0'], 'Oils & Ghee': ['#fff6c9', '#f3df7a'], 'Spices & Masalas': ['#ffe9d6', '#f7b98c'], 'Snacks & Biscuits': ['#fde9d6', '#f6bd8c'], 'Beverages': ['#e0f5fb', '#9edcf0'], 'Packaged & Ready Foods': ['#f3e4ea', '#e0b3c7'], 'Household': ['#efe8fb', '#cdbbf0'], 'Personal Care': ['#fde8f3', '#f5b6d6'] };
const DEFAULT_TINT = ['#e8f8ee', '#a7e3bc'];
function tile(emoji, tint = DEFAULT_TINT) {
  const code = [...emoji].map(c => c.codePointAt(0).toString(16)).join('-') + '-' + tint[0].slice(1), file = `lib-g-${code}.svg`, dest = path.join(UPLOAD_DIR, file);
  if (!fs.existsSync(dest)) {
    fs.mkdirSync(UPLOAD_DIR, { recursive: true });
    fs.writeFileSync(dest, `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 480"><defs><radialGradient id="g" cx="50%" cy="42%" r="75%"><stop offset="0" stop-color="${tint[0]}"/><stop offset="1" stop-color="${tint[1]}"/></radialGradient></defs><rect width="640" height="480" fill="url(#g)"/><ellipse cx="320" cy="392" rx="130" ry="22" fill="#000" opacity=".08"/><text x="320" y="330" font-size="250" text-anchor="middle" font-family="Apple Color Emoji, Segoe UI Emoji, Noto Color Emoji, sans-serif">${emoji}</text></svg>`);
  }
  return file;
}
// weight options for a loose product, priced in proportion to the pack
function weightsFor(price, per) {
  const r = v => Math.round(v * 100) / 100;
  if (per === 'kg') return [['250 g', price / 4], ['500 g', price / 2], ['1 kg', price], ['2 kg', price * 2]].map(([label, p]) => ({ label, price: r(p) }));
  if (per === 'l') return [['250 ml', price / 4], ['500 ml', price / 2], ['1 L', price]].map(([label, p]) => ({ label, price: r(p) }));
  return [];
}

async function seed() {
  // an earlier start of the grocery site filled its library with the restaurant dishes of Food Lens: take them out (only this site's database; the dishes are not used here)
  const dishes = await cols.restaurants.findOne({ slug: 'food-lens-library', system: true });
  if (dishes) { await cols.items.deleteMany({ restaurant_id: dishes._id }); await cols.categories.deleteMany({ restaurant_id: dishes._id }); await cols.restaurants.deleteOne({ _id: dishes._id }); }
  let sys = await cols.restaurants.findOne({ slug: SLUG });
  if (!sys) {
    const id = await nextId('restaurants');
    await cols.restaurants.insertOne({ _id: id, name: NAME, slug: SLUG, owner: 'Grocery Lens', city: '', address: '', tagline: '', theme_color: '#16a34a', logo: null, contact_phone: '', price_paid: 0, paid: false, plan_expires: null, active: true, system: true, created_at: new Date().toISOString().replace('T', ' ').slice(0, 19) });
    sys = await cols.restaurants.findOne({ _id: id });
  }
  const rid = sys._id;
  const cats = new Map((await cols.categories.find({ restaurant_id: rid }).toArray()).map(c => [c.name, c._id]));
  const have = new Set((await cols.items.find({ restaurant_id: rid }).toArray()).map(i => `${i.category_id}|${i.name}`));
  let sort = (await cols.categories.find({ restaurant_id: rid }).sort({ sort: -1 }).limit(1).next())?.sort ?? 0, added = 0;
  for (const [cat, products] of Object.entries(CATALOG)) {
    let cid = cats.get(cat);
    if (!cid) { cid = await nextId('categories'); await cols.categories.insertOne({ _id: cid, restaurant_id: rid, name: cat, sort: ++sort }); cats.set(cat, cid); }
    for (const [name, price, weight, emoji, brand, per] of products) {
      if (have.has(`${cid}|${name}`)) continue;
      await cols.items.insertOne({ _id: await nextId('items'), restaurant_id: rid, category_id: cid, name, description: '', price, brand, weight, weights: weightsFor(price, per), image: tile(emoji, TINT[cat]), available: true, created_at: new Date().toISOString().replace('T', ' ').slice(0, 19) });
      added++;
    }
  }
  return { restaurant_id: rid, added };
}
module.exports = { seed, CATALOG, SLUG, tile };
