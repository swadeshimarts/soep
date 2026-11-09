// The plans shown in the Pricing section of the website. One place to change a price or a feature.
// Prices are rupees per outlet per month, excluding GST. `yearly` is the per-month price when billed yearly.
// The features listed are the ones Food Lens really has; the plans are not enforced automatically: switch a restaurant's features to match its plan under Admin → Setup control.
const PLANS = [
  { id: 'basic', name: 'Basic', tag: 'A digital menu for a single owner', monthly: 99, yearly: 79, intro: 'Everything you need for a digital menu', features: [
    'Digital menu with photos and prices', 'QR code for your menu', 'Unlimited dishes and categories', 'Search and grid / list view for guests',
    'Opening hours with an “Open now” tag', 'Contact, WhatsApp, maps and Wi-Fi on the menu', 'Hide or show a dish any time' ] },
  { id: 'standard', name: 'Standard', tag: 'Billing and a polished menu', monthly: 599, yearly: 499, intro: 'Everything in Basic +', features: [
    'Ready-made dishes library: add a whole menu in minutes', 'Select all, hide and delete in one click', 'Table poster designer: 5 premium templates and a custom one',
    'Your logo and brand colours', 'Counter billing with printing and bill history', 'GST and service charge on bills', 'Hold a bill and resume it later' ] },
  { id: 'professional', name: 'Professional', popular: true, tag: 'Orders from the table, paid online', monthly: 1199, yearly: 999, intro: 'Everything in Standard +', features: [
    'Online ordering from the guest’s phone', 'A QR code for every table', 'Order desk with manager, kitchen and waiter logins', 'Guests track their order live',
    'Pay later or pay with the order', 'Online payments by UPI and card with your own Razorpay', 'Printed QR standees and stickers' ] },
  { id: 'premium', name: 'Premium', tag: 'POS machines, AR and priority support', monthly: 1899, yearly: 1599, intro: 'Everything in Professional +', features: [
    'Pine Labs POS machine: the amount goes to the machine and the bill is paid by itself', 'Works with machines wired to your counter PC or over the internet',
    '3D dishes: “View in AR” on the guest’s phone', 'Automatic 3D model from a dish photo', 'Priority support and set-up help' ] },
];
module.exports = { PLANS };
