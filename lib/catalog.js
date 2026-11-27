// The Food Lens starter menu: common dishes in ready-made categories, so a new restaurant can pick its menu instead of typing it.
// It lives in a hidden "restaurant" (system: true) that the "Add menu" library reads like any other restaurant, so it appears next to
// the menus of real restaurants, which join the library automatically as they publish their dishes.
//
// Seeding only ADDS what is missing (matched by category and dish name), so dishes added here in a later release show up on the next
// start, and nothing an admin edited or removed is overwritten.
// Prices are typical menu prices in rupees, a starting point the restaurant changes. Photos: only dishes that match one of our
// own photos in public/img carry one; the rest show a lettered tile until the restaurant uploads its own photo.
const fs = require('fs');
const path = require('path');
const { cols, nextId } = require('./db');
const { UPLOAD_DIR } = require('./config');

const SLUG = 'food-lens-library', NAME = 'Swadeshi Marts Menu Library';
const IMG_DIR = path.join(__dirname, '..', 'public', 'img');
// A photo of its own for a dish (public/img/dishes, made by scripts/fetch-dish-photos.js); the generic photos and emoji tiles below are the fallback.
const DISH_DIR = path.join(IMG_DIR, 'dishes');
let dishIndex;
function syncAsset(src, dest) {
  if (!fs.existsSync(dest) || fs.statSync(src).size !== fs.statSync(dest).size) fs.copyFileSync(src, dest);
}
function dishPhoto(name) {
  dishIndex ||= (() => { try { return JSON.parse(fs.readFileSync(path.join(DISH_DIR, 'index.json'), 'utf8')); } catch { return {}; } })();
  const f = dishIndex[name]?.file, src = f && path.join(DISH_DIR, f), out = f && `lib-d-${f}`;
  if (!src || !fs.existsSync(src)) return null;
  syncAsset(src, path.join(UPLOAD_DIR, out));
  return out;
}

// [name, price, description, photo]
const CATALOG = {
  'Tea & Coffee': [
    ['Masala Chai', 20, 'Strong tea simmered with milk, ginger and cardamom.', 'tea'], ['Ginger Tea', 20, 'Hot tea with fresh ginger.', 'tea'], ['Elaichi Tea', 20, 'Tea scented with cardamom.', 'tea'],
    ['Lemon Tea', 25, 'Light tea with a squeeze of lemon.', 'tea'], ['Black Tea', 15, 'Plain black tea, no milk.', 'tea'], ['Green Tea', 30, 'Light, refreshing green tea.', 'tea'],
    ['Irani Chai', 30, 'Rich, creamy Hyderabadi style tea.', 'tea'], ['Filter Coffee', 30, 'South Indian decoction coffee with frothy milk.', 'coffee'], ['Hot Coffee', 30, 'Freshly brewed milk coffee.', 'coffee'],
    ['Cappuccino', 90, 'Espresso with steamed milk and foam.', 'coffee'], ['Cafe Latte', 100, 'Smooth espresso with plenty of milk.', 'coffee'], ['Espresso', 70, 'A short, strong shot of coffee.', 'coffee'],
    ['Cold Coffee', 90, 'Chilled coffee blended with milk and ice cream.', 'coffee'], ['Hot Chocolate', 110, 'Thick, creamy cocoa.', 'coffee'], ['Badam Milk', 50, 'Warm milk with almonds and saffron.'], ['Boost', 35, 'Hot malt chocolate drink.'], ['Horlicks', 35, 'Hot malted milk drink.'],
  ],
  'Juices & Shakes': [
    ['Fresh Lime Soda', 40, 'Lime, soda and your choice of sweet or salt.', 'juice'], ['Fresh Lime Juice', 35, 'Freshly squeezed lime.', 'juice'], ['Orange Juice', 70, 'Freshly pressed orange juice.', 'juice'],
    ['Watermelon Juice', 60, 'Cool and fresh watermelon.', 'juice'], ['Pineapple Juice', 70, 'Sweet pineapple juice.', 'juice'], ['Mosambi Juice', 70, 'Fresh sweet lime juice.', 'juice'], ['Pomegranate Juice', 90, 'Fresh pomegranate juice.', 'juice'],
    ['Apple Juice', 80, 'Fresh apple juice.', 'juice'], ['Grape Juice', 70, 'Fresh black grape juice.', 'juice'], ['Mango Juice', 70, 'Thick, sweet mango juice.', 'juice'], ['Carrot Juice', 60, 'Fresh carrot juice.', 'juice'], ['Muskmelon Juice', 60, 'Fresh muskmelon juice.', 'juice'],
    ['Sugarcane Juice', 40, 'Fresh pressed sugarcane with lemon and ginger.', 'juice'], ['Mixed Fruit Juice', 90, 'A blend of seasonal fruits.', 'juice'], ['Banana Milkshake', 80, 'Banana blended with chilled milk.'], ['Chocolate Milkshake', 100, 'Thick chocolate shake.'],
    ['Strawberry Milkshake', 100, 'Strawberry blended with ice cream.'], ['Mango Milkshake', 100, 'Mango blended with chilled milk.'], ['Vanilla Milkshake', 90, 'Classic vanilla shake.'], ['Oreo Milkshake', 120, 'Cookies and cream shake.'],
    ['Lassi (Sweet)', 60, 'Thick sweet curd drink.'], ['Mango Lassi', 80, 'Curd and mango blended thick.'], ['Buttermilk', 25, 'Spiced churned curd with curry leaves.'], ['Rose Milk', 50, 'Chilled milk with rose syrup.'], ['Jigarthanda', 90, 'Madurai style chilled milk dessert drink.'], ['Falooda', 120, 'Rose, vermicelli, basil seeds and ice cream.'],
  ],
  'Soft Drinks': [
    ['Soft Drink (300 ml)', 25, 'Chilled cola, lemon or orange.'], ['Soft Drink (600 ml)', 40, 'Chilled bottle.'], ['Soda', 20, 'Plain or salted soda.'], ['Packaged Water (1 L)', 20, 'Sealed drinking water.'], ['Energy Drink', 110, 'Chilled energy drink.'], ['Cold Drink Float', 80, 'Soft drink with a scoop of ice cream.'],
  ],
  'Breakfast': [
    ['Idli (2 pcs)', 30, 'Soft steamed rice cakes with sambar and chutney.'], ['Idli (4 pcs)', 55, 'Four soft idlis with sambar and chutney.'], ['Medu Vada (2 pcs)', 40, 'Crisp lentil doughnuts with sambar and chutney.'], ['Sambar Idli', 60, 'Idlis soaked in hot sambar.'],
    ['Ghee Podi Idli', 70, 'Idlis tossed with gun powder and ghee.'], ['Pongal', 50, 'Creamy rice and moong dal with pepper and ghee.'], ['Upma', 40, 'Savoury semolina with vegetables.'], ['Poori Masala', 60, 'Puffed fried bread with potato masala.'],
    ['Chapati Kurma', 60, 'Soft chapatis with vegetable kurma.'], ['Parotta Salna', 60, 'Layered parotta with spicy salna.'], ['Kal Dosa', 20, 'Thick soft dosa.', 'dosa'], ['Appam with Stew', 80, 'Lacy appam with coconut milk stew.'],
    ['Idiyappam with Kurma', 60, 'String hoppers with vegetable kurma.'], ['Aloo Paratha', 70, 'Stuffed potato flatbread with curd and pickle.'], ['Paneer Paratha', 90, 'Stuffed paneer flatbread.'], ['Gobi Paratha', 80, 'Stuffed cauliflower flatbread.'],
    ['Poha', 40, 'Flattened rice with onion, peanuts and lemon.'], ['Chole Bhature', 90, 'Spicy chickpeas with fried bread.'], ['Bread Omelette', 50, 'Egg omelette between toasted bread.'], ['Bread Toast with Jam', 40, 'Toasted bread, butter and jam.', 'bunjam'],
    ['Bun Butter Jam', 40, 'Soft bun with butter and jam.', 'bunjam'], ['Masala Omelette', 50, 'Egg omelette with onion, chilli and coriander.'], ['Boiled Eggs (2)', 30, 'Two boiled eggs with pepper.'], ['Corn Flakes with Milk', 70, 'Crisp flakes with chilled milk.'],
  ],
  'Dosa & Uttapam': [
    ['Plain Dosa', 40, 'Crisp golden dosa with sambar and chutneys.', 'dosa'], ['Ghee Dosa', 60, 'Crisp dosa roasted in ghee.', 'dosa'], ['Masala Dosa', 70, 'Dosa filled with spiced potato.', 'dosa'], ['Ghee Roast', 80, 'Large paper-thin dosa roasted in ghee.', 'dosa'],
    ['Mysore Masala Dosa', 90, 'Dosa smeared with red chutney and potato masala.', 'dosa'], ['Onion Dosa', 60, 'Dosa topped with chopped onion.', 'dosa'], ['Rava Dosa', 70, 'Lacy crisp semolina dosa.', 'dosa'], ['Onion Rava Dosa', 80, 'Rava dosa with onion and green chilli.', 'dosa'],
    ['Paneer Dosa', 100, 'Dosa filled with spiced paneer.', 'dosa'], ['Cheese Dosa', 100, 'Dosa with melted cheese.', 'dosa'], ['Podi Dosa', 60, 'Dosa dusted with spicy gun powder.', 'dosa'], ['Set Dosa (3 pcs)', 60, 'Soft, thick dosas with chutney and sagu.', 'dosa'],
    ['Egg Dosa', 70, 'Dosa topped with a beaten egg.', 'dosa'], ['Pesarattu', 70, 'Green moong dal dosa.', 'dosa'], ['Plain Uttapam', 60, 'Thick soft pancake with chutney and sambar.'], ['Onion Uttapam', 70, 'Uttapam topped with onion.'],
    ['Tomato Uttapam', 70, 'Uttapam topped with tomato.'], ['Mixed Veg Uttapam', 80, 'Uttapam topped with vegetables.'],
  ],
  'Starters (Veg)': [
    ['Paneer Tikka', 220, 'Charred paneer cubes marinated in spiced curd.', 'kebab'], ['Gobi Manchurian', 140, 'Crisp cauliflower tossed in a tangy sauce.'], ['Mushroom Manchurian', 160, 'Mushrooms in a spicy Manchurian sauce.'],
    ['Chilli Paneer', 190, 'Paneer tossed with capsicum and green chilli.'], ['Paneer 65', 190, 'Spicy fried paneer with curry leaves.'], ['Gobi 65', 140, 'Crisp spicy fried cauliflower.'], ['Baby Corn Fry', 150, 'Crisp spiced baby corn.'],
    ['Veg Spring Rolls', 130, 'Crisp rolls filled with vegetables.'], ['Veg Cutlet', 100, 'Crumb-fried vegetable patties.'], ['Hara Bhara Kabab', 160, 'Spinach and green pea patties.', 'kebab'], ['Veg Seekh Kabab', 170, 'Spiced vegetable kebabs from the tandoor.', 'kebab'],
    ['Mushroom Tikka', 190, 'Tandoori mushrooms.', 'kebab'], ['Crispy Corn', 140, 'Golden fried sweet corn tossed with spices.'], ['Onion Pakoda', 70, 'Crisp onion fritters.'], ['Mirchi Bajji', 60, 'Chilli fritters in gram flour batter.'],
    ['Aloo Bonda', 50, 'Spiced potato balls in a gram batter.'], ['Samosa (2 pcs)', 40, 'Crisp pastry with spiced potato filling.'], ['Paneer Pakora', 160, 'Paneer fritters in gram flour batter.'], ['Cheese Balls', 150, 'Crisp balls with a molten cheese centre.'], ['Veg Platter', 320, 'An assortment of our best veg starters.'],
  ],
  'Starters (Non-Veg)': [
    ['Chicken 65', 180, 'Spicy, crisp fried chicken with curry leaves.', 'chicken'], ['Chicken Lollipop', 200, 'Frenched wings, fried and tossed in a spicy glaze.', 'chicken'], ['Chilli Chicken', 190, 'Chicken tossed with capsicum and green chilli.', 'chicken'],
    ['Chicken Manchurian', 190, 'Chicken in a tangy Manchurian sauce.', 'chicken'], ['Chicken Pakora', 170, 'Crisp chicken fritters.', 'chicken'], ['Chicken Fry', 180, 'Spiced fried chicken pieces.', 'chicken'], ['Pepper Chicken', 200, 'Chicken tossed with crushed pepper.', 'chicken'],
    ['Chicken Tikka', 230, 'Tandoori chicken cubes marinated in spiced curd.', 'kebab'], ['Tandoori Chicken (Half)', 250, 'Chicken marinated in yoghurt and spices, roasted in the tandoor.', 'kebab'], ['Tandoori Chicken (Full)', 440, 'A whole tandoori chicken.', 'kebab'],
    ['Chicken Seekh Kabab', 230, 'Minced chicken kebabs from the tandoor.', 'kebab'], ['Malai Tikka', 240, 'Creamy, mild chicken tikka.', 'kebab'], ['Hariyali Chicken Tikka', 240, 'Chicken in a mint and coriander marinade.', 'kebab'], ['Fish Fry', 220, 'Crisp spiced fish fillets.'],
    ['Fish Finger', 230, 'Crumb-fried fish strips with dip.'], ['Prawn Fry', 280, 'Crisp spiced prawns.'], ['Chilli Prawns', 290, 'Prawns tossed with capsicum and chilli.'], ['Mutton Seekh Kabab', 280, 'Minced mutton kebabs from the tandoor.', 'kebab'], ['Chicken Wings (6 pcs)', 210, 'Crisp wings with your choice of sauce.', 'chicken'], ['Egg Pakora', 90, 'Boiled egg in crisp gram batter.'],
  ],
  'Soups': [
    ['Tomato Soup', 80, 'Smooth tomato soup with croutons.'], ['Sweet Corn Veg Soup', 90, 'Creamy sweet corn soup with vegetables.'], ['Veg Hot & Sour Soup', 90, 'Tangy and peppery vegetable soup.'], ['Veg Manchow Soup', 90, 'Spicy soup with crisp noodles on top.'],
    ['Cream of Mushroom Soup', 100, 'Creamy mushroom soup.'], ['Lemon Coriander Soup', 90, 'Light soup with lemon and coriander.'], ['Chicken Sweet Corn Soup', 110, 'Sweet corn soup with shredded chicken.'], ['Chicken Hot & Sour Soup', 110, 'Tangy and peppery chicken soup.'],
    ['Chicken Clear Soup', 100, 'Light chicken broth with pepper.'], ['Mutton Soup', 130, 'Slow-cooked mutton broth with spices.'],
  ],
  'Burgers & Sandwiches': [
    ['Veg Burger', 90, 'Crisp veg patty, lettuce and sauce in a toasted bun.', 'burger'], ['Cheese Veg Burger', 110, 'Veg burger with a slice of cheese.', 'burger'], ['Paneer Burger', 130, 'Crisp paneer patty burger.', 'burger'], ['Aloo Tikki Burger', 80, 'Spiced potato patty burger.', 'burger'],
    ['Chicken Burger', 130, 'Crisp chicken patty, lettuce and mayo.', 'burger'], ['Cheese Chicken Burger', 150, 'Chicken burger with melted cheese.', 'burger'], ['Double Chicken Burger', 190, 'Two chicken patties, cheese and sauce.', 'burger'], ['Zinger Burger', 160, 'Spicy crispy chicken fillet burger.', 'burger'],
    ['Egg Burger', 90, 'Egg patty burger with sauce.', 'burger'], ['Veg Sandwich', 70, 'Fresh vegetables and chutney on toasted bread.'], ['Veg Cheese Sandwich', 90, 'Toasted sandwich with vegetables and cheese.'], ['Grilled Paneer Sandwich', 120, 'Paneer and onion, grilled.'],
    ['Club Sandwich', 140, 'Triple-decker with vegetables and cheese.'], ['Chicken Sandwich', 120, 'Shredded chicken with mayo, toasted.'], ['Chicken Cheese Sandwich', 140, 'Chicken and cheese, grilled.'], ['Egg Sandwich', 80, 'Egg and onion on toasted bread.'], ['Bombay Masala Sandwich', 80, 'Spiced potato and chutney sandwich.'],
  ],
  'Pizza': [
    ['Margherita Pizza', 180, 'Tomato sauce, mozzarella and basil.', 'pizza'], ['Cheese Pizza', 200, 'Loaded with mozzarella.', 'pizza'], ['Veg Supreme Pizza', 240, 'Onion, capsicum, tomato, corn and olives.', 'pizza'], ['Farmhouse Pizza', 260, 'Mushroom, capsicum, onion and tomato.', 'pizza'],
    ['Paneer Tikka Pizza', 270, 'Paneer tikka, onion and capsicum.', 'pizza'], ['Mexican Green Wave Pizza', 260, 'Jalapeno, capsicum and spicy herbs.', 'pizza'], ['Corn & Cheese Pizza', 220, 'Sweet corn and extra cheese.', 'pizza'], ['Chicken Tikka Pizza', 290, 'Chicken tikka, onion and capsicum.', 'pizza'],
    ['Pepperoni Pizza', 320, 'Chicken pepperoni and mozzarella.', 'pizza'], ['BBQ Chicken Pizza', 300, 'Barbecue chicken, onion and capsicum.', 'pizza'], ['Chicken Supreme Pizza', 320, 'Chicken, sausage, onion and capsicum.', 'pizza'], ['Garlic Bread', 110, 'Toasted bread with garlic butter.', 'pizza'], ['Cheese Garlic Bread', 150, 'Garlic bread with melted cheese.', 'pizza'],
  ],
  'Pasta & Noodles': [
    ['White Sauce Pasta', 180, 'Penne in a creamy white sauce with vegetables.', 'pasta'], ['Red Sauce Pasta', 170, 'Penne in a tangy tomato sauce.', 'pasta'], ['Pink Sauce Pasta', 190, 'Penne in a creamy tomato sauce.', 'pasta'], ['Chicken Alfredo Pasta', 230, 'Pasta and chicken in a creamy sauce.', 'pasta'],
    ['Macaroni & Cheese', 170, 'Macaroni baked in a cheesy sauce.', 'pasta'], ['Spaghetti Aglio e Olio', 190, 'Spaghetti with garlic, chilli and olive oil.', 'pasta'], ['Baked Pasta', 220, 'Pasta baked with cheese.', 'pasta'], ['Veg Hakka Noodles', 130, 'Wok-tossed noodles with vegetables.', 'pasta'],
    ['Egg Hakka Noodles', 150, 'Wok-tossed noodles with egg.', 'pasta'], ['Chicken Hakka Noodles', 170, 'Wok-tossed noodles with chicken.', 'pasta'], ['Schezwan Noodles', 150, 'Spicy Schezwan noodles with vegetables.', 'pasta'], ['Chicken Schezwan Noodles', 180, 'Spicy Schezwan noodles with chicken.', 'pasta'],
    ['Singapore Noodles', 170, 'Thin noodles with curry flavour and vegetables.', 'pasta'], ['Chilli Garlic Noodles', 150, 'Noodles tossed with garlic and chilli.', 'pasta'], ['Veg Chow Mein', 130, 'Stir-fried noodles with crunchy vegetables.', 'pasta'], ['Chicken Chow Mein', 170, 'Stir-fried noodles with chicken and vegetables.', 'pasta'],
  ],
  'Momos & Rolls': [
    ['Veg Steamed Momos (6 pcs)', 80, 'Steamed dumplings filled with vegetables.', 'momos'], ['Paneer Steamed Momos (6 pcs)', 100, 'Steamed dumplings filled with paneer.', 'momos'], ['Chicken Steamed Momos (6 pcs)', 100, 'Steamed dumplings filled with chicken.', 'momos'],
    ['Veg Fried Momos (6 pcs)', 90, 'Crisp fried vegetable dumplings.', 'momos'], ['Chicken Fried Momos (6 pcs)', 110, 'Crisp fried chicken dumplings.', 'momos'], ['Chicken Pan Fried Momos (6 pcs)', 120, 'Pan-fried chicken dumplings in sauce.', 'momos'],
    ['Chicken Kurkure Momos (6 pcs)', 130, 'Crunchy coated chicken dumplings.', 'momos'], ['Cheese Corn Momos (6 pcs)', 110, 'Dumplings with cheese and sweet corn.', 'momos'], ['Veg Roll', 80, 'Vegetable filling rolled in a soft wrap.', 'tacos'], ['Paneer Roll', 110, 'Spiced paneer rolled in a soft wrap.', 'tacos'],
    ['Egg Roll', 80, 'Egg and onion rolled in a paratha.', 'tacos'], ['Chicken Roll', 110, 'Chicken tikka rolled in a paratha.', 'tacos'], ['Chicken Shawarma', 120, 'Grilled chicken, garlic sauce and salad in a wrap.', 'tacos'], ['Falafel Wrap', 120, 'Chickpea falafel with hummus and salad.', 'tacos'],
    ['Veg Tacos', 120, 'Crisp shells with beans, salad and salsa.', 'tacos'], ['Chicken Tacos', 140, 'Crisp shells with spiced chicken and salsa.', 'tacos'], ['Veg Burrito', 150, 'Beans, rice and vegetables in a soft tortilla.', 'tacos'],
  ],
  'Rice & Biryani': [
    ['Veg Biryani', 160, 'Basmati rice cooked with vegetables and spices, with raita.', 'rice'], ['Paneer Biryani', 200, 'Basmati rice layered with spiced paneer, with raita.', 'rice'], ['Egg Biryani', 160, 'Biryani with boiled eggs and raita.', 'rice'],
    ['Chicken Biryani', 200, 'Fragrant basmati rice layered with marinated chicken, with raita.', 'rice'], ['Chicken 65 Biryani', 230, 'Chicken biryani topped with Chicken 65.', 'rice'], ['Chicken Dum Biryani', 220, 'Slow-cooked dum style chicken biryani.', 'rice'], ['Mutton Biryani', 290, 'Basmati rice with tender mutton, with raita.', 'rice'],
    ['Prawn Biryani', 280, 'Biryani with spiced prawns.', 'rice'], ['Fish Biryani', 260, 'Biryani with spiced fish.', 'rice'], ['Hyderabadi Chicken Biryani', 240, 'Hyderabadi dum biryani with a rich masala.', 'rice'], ['Plain Biryani Rice', 100, 'Spiced biryani rice with raita.', 'rice'],
    ['Veg Fried Rice', 120, 'Wok-tossed rice with vegetables.', 'rice'], ['Egg Fried Rice', 140, 'Wok-tossed rice with scrambled egg.', 'rice'], ['Chicken Fried Rice', 160, 'Wok-tossed rice with chicken.', 'rice'], ['Schezwan Fried Rice', 140, 'Spicy Schezwan fried rice.', 'rice'],
    ['Jeera Rice', 90, 'Basmati rice tempered with cumin.', 'rice'], ['Steamed Rice', 60, 'Plain steamed rice.', 'rice'], ['Curd Rice', 70, 'Rice mixed with curd and tempered.', 'rice'], ['Lemon Rice', 70, 'Tangy rice with peanuts and curry leaves.', 'rice'], ['Tamarind Rice', 70, 'Tangy puliyodharai.', 'rice'],
    ['Tomato Rice', 70, 'Rice cooked with tomato and spices.', 'rice'], ['Sambar Rice', 80, 'Rice cooked with lentils and vegetables.', 'rice'], ['Veg Pulao', 120, 'Mildly spiced rice with vegetables.', 'rice'], ['Kashmiri Pulao', 150, 'Sweet pulao with fruit and nuts.', 'rice'],
  ],
  'Meals & Combos': [
    ['Veg Meals', 120, 'Rice, sambar, rasam, two vegetables, curd, pickle and papad.', 'rice'], ['Non-Veg Meals (Chicken)', 180, 'Rice, chicken curry, fry, rasam, curd and papad.', 'rice'], ['Fish Meals', 200, 'Rice, fish curry, fish fry, rasam, curd and papad.', 'rice'],
    ['Mini Meals', 90, 'Rice, sambar, one vegetable, curd and papad.', 'rice'], ['Curd Rice Combo', 90, 'Curd rice with pickle and papad.', 'rice'], ['North Indian Thali', 200, 'Dal, paneer, vegetable, rice, roti, salad and sweet.'], ['South Indian Thali', 180, 'Rice, sambar, rasam, kootu, poriyal, curd, payasam.'],
    ['Biryani Combo', 250, 'Chicken biryani, starter and a soft drink.', 'rice'], ['Burger Combo', 220, 'Burger, fries and a soft drink.', 'burger'], ['Pizza Combo', 360, 'Pizza, garlic bread and two soft drinks.', 'pizza'], ['Snack Combo', 150, 'Samosa, tea and one more snack.'],
  ],
  'Chinese': [
    ['Veg Manchurian (Dry)', 150, 'Vegetable balls tossed dry in Manchurian sauce.'], ['Veg Manchurian (Gravy)', 160, 'Vegetable balls in Manchurian gravy.'], ['Chilli Gobi', 150, 'Cauliflower tossed with capsicum and chilli.'], ['Veg Schezwan Fried Rice', 140, 'Spicy fried rice with vegetables.', 'rice'],
    ['Paneer Chilli (Gravy)', 200, 'Paneer in a spicy chilli gravy.'], ['Chicken Manchurian (Gravy)', 200, 'Chicken in Manchurian gravy.'], ['Chicken Lollipop (6 pcs)', 220, 'Fried chicken wings in a spicy glaze.', 'chicken'], ['Dragon Chicken', 220, 'Crisp chicken in a sweet and spicy sauce.', 'chicken'],
    ['Chicken Triple Rice', 220, 'Rice and noodles with chicken in a rich sauce.', 'rice'], ['Hot Garlic Chicken', 210, 'Chicken in a hot garlic sauce.', 'chicken'], ['Honey Chilli Potato', 130, 'Crisp potato fingers in a honey chilli glaze.', 'fries'],
  ],
  'Chaat & Snacks': [
    ['Pani Puri (6 pcs)', 40, 'Crisp puris with spiced water and filling.'], ['Sev Puri', 50, 'Crisp puris topped with chutneys and sev.'], ['Bhel Puri', 50, 'Puffed rice with chutneys, onion and tomato.'], ['Dahi Puri', 60, 'Crisp puris with curd and chutneys.'],
    ['Papdi Chaat', 60, 'Crisp papdi with curd, chutneys and sev.'], ['Samosa Chaat', 70, 'Samosa with chole, curd and chutneys.'], ['Aloo Tikki Chaat', 70, 'Crisp potato patties with curd and chutneys.'], ['Pav Bhaji', 100, 'Spiced mashed vegetables with buttered pav.'],
    ['Vada Pav', 30, 'Spiced potato fritter in a soft pav.'], ['Dabeli', 40, 'Sweet and spicy potato filling in a bun.'], ['Masala Pav', 70, 'Pav tossed in a spicy masala.'], ['French Fries', 90, 'Crisp golden fries.', 'fries'],
    ['Peri Peri Fries', 110, 'Fries tossed with peri peri seasoning.', 'fries'], ['Cheese Fries', 130, 'Fries topped with melted cheese.', 'fries'], ['Potato Wedges', 110, 'Seasoned crisp potato wedges.', 'fries'], ['Corn Chaat', 60, 'Sweet corn tossed with lemon and spices.'],
    ['Peanut Masala', 40, 'Peanuts with onion, tomato and chilli.'], ['Sundal', 30, 'Tempered boiled chickpeas with coconut.'], ['Murukku', 30, 'Crisp spiral snack.'], ['Banana Chips', 30, 'Crisp banana chips.'], ['Maggi Noodles', 50, 'Classic masala instant noodles.', 'pasta'], ['Veg Maggi', 60, 'Maggi with vegetables.', 'pasta'], ['Cheese Maggi', 80, 'Maggi with melted cheese.', 'pasta'],
  ],
  'Main Course (Veg)': [
    ['Paneer Butter Masala', 220, 'Paneer in a rich, creamy tomato gravy.'], ['Kadai Paneer', 220, 'Paneer with capsicum in a spiced kadai gravy.'], ['Palak Paneer', 210, 'Paneer in a smooth spinach gravy.'], ['Shahi Paneer', 230, 'Paneer in a creamy cashew gravy.'],
    ['Paneer Tikka Masala', 230, 'Grilled paneer in a spicy masala.'], ['Matar Paneer', 200, 'Paneer and green peas in a tomato gravy.'], ['Dal Tadka', 140, 'Yellow lentils tempered with garlic and cumin.'], ['Dal Makhani', 170, 'Slow-cooked black lentils with butter and cream.'],
    ['Chana Masala', 150, 'Chickpeas in a spicy onion-tomato gravy.'], ['Aloo Gobi', 150, 'Potato and cauliflower dry masala.'], ['Aloo Jeera', 130, 'Potatoes tossed with cumin.'], ['Bhindi Masala', 150, 'Okra cooked with onion and spices.'],
    ['Baingan Bharta', 160, 'Smoky mashed brinjal with spices.'], ['Mix Veg Curry', 150, 'Seasonal vegetables in a mild gravy.'], ['Veg Kolhapuri', 170, 'Vegetables in a fiery Kolhapuri gravy.'], ['Malai Kofta', 200, 'Paneer and potato dumplings in a creamy gravy.'],
    ['Mushroom Masala', 190, 'Mushrooms in a spicy onion gravy.'], ['Veg Kurma', 140, 'Vegetables in a coconut gravy.'], ['Sambar', 80, 'Lentil and vegetable stew.'], ['Egg Curry', 150, 'Boiled eggs in a spicy onion gravy.'], ['Egg Masala', 150, 'Eggs in a thick masala.'], ['Dal Fry', 130, 'Lentils with onion and tomato.'], ['Jeera Aloo', 130, 'Cumin-tempered potatoes.'],
  ],
  'Main Course (Non-Veg)': [
    ['Butter Chicken', 260, 'Tandoori chicken in a rich, buttery tomato gravy.', 'chicken'], ['Chicken Tikka Masala', 260, 'Grilled chicken in a spiced masala.', 'chicken'], ['Kadai Chicken', 250, 'Chicken with capsicum in a spicy kadai gravy.', 'chicken'], ['Chicken Curry', 220, 'Home style chicken curry.', 'chicken'],
    ['Chicken Chettinad', 250, 'Fiery Chettinad chicken with freshly ground spices.', 'chicken'], ['Pepper Chicken Masala', 240, 'Chicken with crushed pepper in a thick gravy.', 'chicken'], ['Chicken Korma', 250, 'Chicken in a mild, creamy gravy.', 'chicken'], ['Chicken Do Pyaza', 240, 'Chicken cooked with plenty of onion.', 'chicken'],
    ['Chicken Salna', 200, 'Spicy Tamil style salna for parotta.', 'chicken'], ['Mutton Curry', 320, 'Tender mutton in a spiced gravy.'], ['Mutton Rogan Josh', 340, 'Kashmiri style mutton in a red gravy.'], ['Mutton Chukka', 330, 'Dry roasted mutton with pepper and onion.'],
    ['Fish Curry', 260, 'Fish in a tangy coconut gravy.'], ['Fish Masala', 270, 'Fish in a spicy masala.'], ['Prawn Masala', 300, 'Prawns in a spicy onion masala.'], ['Egg Bhurji', 100, 'Spiced scrambled eggs.'], ['Kothu Parotta (Egg)', 120, 'Shredded parotta tossed with egg and salna.'], ['Kothu Parotta (Chicken)', 160, 'Shredded parotta tossed with chicken and salna.'],
  ],
  'Breads': [
    ['Chapati', 15, 'Soft whole wheat bread.'], ['Phulka', 12, 'Puffed soft wheat bread.'], ['Tandoori Roti', 20, 'Whole wheat bread from the tandoor.'], ['Butter Roti', 25, 'Tandoori roti brushed with butter.'], ['Plain Naan', 35, 'Soft leavened bread from the tandoor.'],
    ['Butter Naan', 45, 'Naan brushed with butter.'], ['Garlic Naan', 55, 'Naan topped with garlic and coriander.'], ['Cheese Naan', 80, 'Naan stuffed with cheese.'], ['Kulcha', 45, 'Soft stuffed bread from the tandoor.'], ['Aloo Kulcha', 60, 'Kulcha stuffed with spiced potato.'],
    ['Parotta', 20, 'Flaky layered Kerala style bread.'], ['Veechu Parotta', 30, 'Paper-thin flaky parotta.'], ['Poori (2 pcs)', 40, 'Puffed fried bread.'], ['Bhatura', 40, 'Fluffy fried bread.'], ['Lachha Paratha', 45, 'Layered whole wheat paratha.'], ['Rumali Roti', 30, 'Paper-thin handkerchief bread.'], ['Ragi Dosa', 60, 'Healthy finger millet dosa.', 'dosa'],
  ],
  'Salads & Raita': [
    ['Green Salad', 60, 'Cucumber, onion, tomato and carrot.', 'salad'], ['Kachumber Salad', 70, 'Diced cucumber, tomato and onion with lemon.', 'salad'], ['Russian Salad', 120, 'Fruits and vegetables in a creamy dressing.', 'salad'], ['Greek Salad', 160, 'Cucumber, olives, feta and tomato.', 'salad'],
    ['Caesar Salad', 170, 'Lettuce, croutons and Caesar dressing.', 'salad'], ['Chicken Salad', 180, 'Grilled chicken on fresh greens.', 'salad'], ['Sprouts Salad', 80, 'Mixed sprouts with onion, tomato and lemon.', 'salad'], ['Boondi Raita', 50, 'Curd with crisp boondi.'],
    ['Onion Raita', 50, 'Curd with chopped onion.'], ['Mixed Veg Raita', 60, 'Curd with chopped vegetables.'], ['Plain Curd', 30, 'Fresh set curd.'], ['Papad (Roasted)', 15, 'Roasted papad.'], ['Papad (Fried)', 20, 'Crisp fried papad.'], ['Pickle', 10, 'Spicy mixed pickle.'],
  ],
  'Desserts': [
    ['Gulab Jamun (2 pcs)', 50, 'Soft milk dumplings in sugar syrup.'], ['Rasmalai (2 pcs)', 80, 'Soft cottage cheese discs in chilled saffron milk.'], ['Rasgulla (2 pcs)', 50, 'Spongy cottage cheese balls in syrup.'], ['Gajar Halwa', 80, 'Warm carrot halwa with nuts.'],
    ['Kesari', 40, 'Sweet semolina with saffron and ghee.'], ['Payasam', 50, 'Traditional sweet milk pudding with vermicelli.'], ['Kheer', 60, 'Creamy rice pudding.'], ['Jalebi', 50, 'Crisp spirals soaked in sugar syrup.'],
    ['Moong Dal Halwa', 90, 'Rich, slow-cooked moong dal halwa.'], ['Ice Cream (Vanilla)', 50, 'A scoop of vanilla ice cream.'], ['Ice Cream (Chocolate)', 60, 'A scoop of chocolate ice cream.'], ['Ice Cream (Strawberry)', 60, 'A scoop of strawberry ice cream.'],
    ['Ice Cream (Butterscotch)', 60, 'A scoop of butterscotch ice cream.'], ['Sundae', 120, 'Ice cream with sauce, nuts and fruit.'], ['Brownie with Ice Cream', 140, 'Warm chocolate brownie with vanilla ice cream.', 'cake'], ['Sizzling Brownie', 170, 'Hot brownie, ice cream and chocolate sauce.', 'cake'],
    ['Chocolate Cake (Slice)', 90, 'A moist slice of chocolate cake.', 'cake'], ['Black Forest Cake (Slice)', 90, 'Chocolate sponge, cream and cherry.', 'cake'], ['Pineapple Cake (Slice)', 80, 'Soft sponge with pineapple and cream.', 'cake'], ['Red Velvet Cake (Slice)', 110, 'Red velvet sponge with cream cheese frosting.', 'cake'],
    ['Cheesecake (Slice)', 130, 'Creamy baked cheesecake.', 'cake'], ['Fruit Salad with Ice Cream', 110, 'Seasonal fruit with a scoop of ice cream.'], ['Gulab Jamun with Ice Cream', 90, 'Hot gulab jamun with a scoop of vanilla.'], ['Chocolate Lava Cake', 130, 'Warm cake with a molten centre.', 'cake'],
  ],
  'Bakery': [
    ['Plain Cake (Slice)', 40, 'Soft vanilla sponge slice.', 'cake'], ['Muffin', 50, 'Soft baked muffin.', 'cake'], ['Chocolate Cupcake', 60, 'Chocolate cupcake with frosting.', 'cake'], ['Veg Puff', 25, 'Flaky puff pastry with spiced vegetables.'], ['Egg Puff', 30, 'Flaky puff pastry with egg masala.'], ['Chicken Puff', 35, 'Flaky puff pastry with chicken filling.'],
    ['Paneer Puff', 35, 'Flaky puff pastry with paneer filling.'], ['Cream Bun', 30, 'Soft bun with sweet cream.', 'bunjam'], ['Jam Bun', 25, 'Soft bun filled with jam.', 'bunjam'], ['Butter Biscuit (Pack)', 30, 'Crisp butter biscuits.'], ['Rusk (Pack)', 30, 'Crisp tea-time rusk.'], ['Bread (Loaf)', 40, 'Fresh sandwich bread loaf.'], ['Doughnut', 50, 'Soft glazed doughnut.', 'cake'], ['Croissant', 70, 'Flaky buttery croissant.'],
  ],
};

// Dishes with no matching photo get an illustrated tile: the food's emoji on a warm gradient (an SVG file, so it stays sharp at any size).
// It is a stand-in until the restaurant uploads its own photo.
const EMOJI = [
  [/biryani|pulao|rice|meals?\b|thali|combo/, '🍛'], [/pizza|garlic bread/, '🍕'], [/burger/, '🍔'], [/fries|wedges|chips/, '🍟'], [/pasta|spaghetti|macaroni|noodles|chow|maggi/, '🍜'],
  [/momo|samosa|dumpling/, '🥟'], [/roll|shawarma|wrap|burrito|taco|falafel/, '🌯'], [/sandwich|pav\b|vada pav|dabeli/, '🥪'], [/soup/, '🥣'], [/salad|kachumber/, '🥗'], [/raita|curd|lassi|buttermilk/, '🥛'],
  [/milkshake|shake|falooda|badam milk|rose milk|jigarthanda|boost|horlicks|hot chocolate/, '🥤'], [/lime|lemon/, '🍋'], [/orange|mosambi/, '🍊'], [/watermelon/, '🍉'], [/pineapple/, '🍍'], [/mango/, '🥭'], [/apple/, '🍎'],
  [/grape/, '🍇'], [/pomegranate/, '🍎'], [/carrot/, '🥕'], [/sugarcane|juice/, '🧃'], [/tea|chai/, '🍵'], [/coffee|espresso|cappuccino|latte/, '☕'], [/water/, '💧'], [/soft drink|soda|energy|cold drink/, '🥤'],
  [/ice cream|sundae/, '🍨'], [/cake|brownie|muffin|cupcake|cheesecake/, '🍰'], [/doughnut/, '🍩'], [/croissant|puff/, '🥐'], [/biscuit|rusk/, '🍪'], [/bun\b|bread/, '🍞'],
  [/gulab|jalebi|halwa|kesari|payasam|kheer|rasmalai|rasgulla/, '🍮'], [/egg|omelette|bhurji/, '🍳'], [/prawn|shrimp/, '🍤'], [/fish/, '🐟'], [/mutton|lamb|rogan/, '🥩'],
  [/tikka|kabab|kebab|tandoori|seekh|platter/, '🍢'], [/chicken|lollipop|wings|65|dragon/, '🍗'], [/naan|roti|chapati|phulka|paratha|parotta|kulcha|poori|bhatura|papad/, '🫓'], [/idli/, '🍚'], [/uttapam|dosa|appam|pongal|upma|poha/, '🥞'],
  [/mushroom/, '🍄'], [/corn/, '🌽'], [/gobi|cauliflower|broccoli/, '🥦'], [/aloo|potato|bonda/, '🥔'], [/baingan|brinjal/, '🍆'], [/pickle/, '🥒'], [/peanut|sundal/, '🥜'], [/murukku/, '🥨'],
  [/vada|pakoda|pakora|bajji|cutlet|balls/, '🧆'], [/paneer|dal|curry|masala|kurma|korma|salna|kadai|sambar|kofta|chana|bhaji|manchurian|chilli|gravy|bhindi|kolhapuri/, '🍲'],
];
const PALETTE = [['#ff9a8b', '#ff3d5a'], ['#ffb347', '#ff6b35'], ['#ffd166', '#f4a261'], ['#f6a5b5', '#e0426f'], ['#ffa07a', '#e8590c'], ['#f7b267', '#e5383b']];
function emojiFor(name) { const n = name.toLowerCase(); return (EMOJI.find(([re]) => re.test(n)) || [0, '🍽️'])[1]; }
function emojiPhoto(emoji) {
  const code = [...emoji].map(c => c.codePointAt(0).toString(16)).join('-'), file = `lib-e-${code}.svg`, dest = path.join(UPLOAD_DIR, file);
  if (!fs.existsSync(dest)) {
    const [a, b] = PALETTE[[...emoji][0].codePointAt(0) % PALETTE.length];
    fs.writeFileSync(dest, `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 480"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient></defs><rect width="640" height="480" fill="url(#g)"/><circle cx="320" cy="240" r="170" fill="#fff" fill-opacity=".22"/><text x="320" y="240" font-size="230" text-anchor="middle" dominant-baseline="central" font-family="Apple Color Emoji,Segoe UI Emoji,Noto Color Emoji,sans-serif">${emoji}</text></svg>`);
  }
  return file;
}

async function seedCatalog() {
  if (require('./brand').GROCERY) return require('./catalog-grocery').seed(); // the grocery site's library holds groceries, not dishes
  let sys = await cols.restaurants.findOne({ slug: SLUG });
  if (!sys) {
    const id = await nextId('restaurants');
    await cols.restaurants.insertOne({
      _id: id, name: NAME, slug: SLUG, owner: 'Swadeshi Marts', city: '', address: '', tagline: '', theme_color: '#0b55b8', logo: null,
      contact_phone: '', price_paid: 0, paid: false, plan_expires: null, active: true, system: true, created_at: new Date().toISOString().replace('T', ' ').slice(0, 19),
    });
    sys = await cols.restaurants.findOne({ _id: id });
  }
  const rid = sys._id;
  const photos = new Map(); // photo key -> file in the uploads folder
  const photoFor = key => {
    if (!key) return null;
    if (!photos.has(key)) {
      const src = path.join(IMG_DIR, `${key}.jpg`), name = `lib-${key}.jpg`;
      if (fs.existsSync(src)) { syncAsset(src, path.join(UPLOAD_DIR, name)); photos.set(key, name); } else photos.set(key, null);
    }
    return photos.get(key);
  };
  const cats = new Map((await cols.categories.find({ restaurant_id: rid }).toArray()).map(c => [c.name, c._id]));
  const existing = new Map((await cols.items.find({ restaurant_id: rid }).toArray()).map(i => [`${i.category_id}|${i.name}`, i]));
  let sort = (await cols.categories.find({ restaurant_id: rid }).sort({ sort: -1 }).limit(1).next())?.sort ?? 0, added = 0;
  for (const [cat, dishes] of Object.entries(CATALOG)) {
    let cid = cats.get(cat);
    if (!cid) { cid = await nextId('categories'); await cols.categories.insertOne({ _id: cid, restaurant_id: rid, name: cat, sort: ++sort }); cats.set(cat, cid); }
    for (const [name, price, description, photo] of dishes) {
      const image = dishPhoto(name) || photoFor(photo) || emojiPhoto(emojiFor(name)), had = existing.get(`${cid}|${name}`);
      const refreshed = await cols.items.updateMany({ $and: [{ name }, { image: /^lib-/ }, { image: { $ne: image } }] }, { $set: { image } });
      added += refreshed.modifiedCount || 0;
      if (had) { // only our own stand-ins (lib-*) are replaced, never a photo a restaurant uploaded
        if (!had.image || (had.image !== image && /^lib-/.test(had.image))) { await cols.items.updateOne({ _id: had._id }, { $set: { image } }); added++; } continue; } // older releases left some dishes without a picture
      await cols.items.insertOne({ _id: await nextId('items'), restaurant_id: rid, category_id: cid, name, description: description || '', price, image, available: true, created_at: new Date().toISOString().replace('T', ' ').slice(0, 19) });
      added++;
    }
  }
  return { restaurant_id: rid, added };
}
module.exports = { seedCatalog, CATALOG, SLUG };
