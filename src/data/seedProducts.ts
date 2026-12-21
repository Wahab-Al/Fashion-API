export type ProductSeed = {
  name: string
  slug: string
  category: 'Clothing' | 'Footwear' | 'Accessories'
  price: number
  old_price: number
  rating: number
  description: string
  img_url: string
  sub_img_url: string[]
}

const products: ProductSeed[] = [
  { name: 'Classic Fedora Hat', slug: 'black-hat', category: 'Accessories', price: 45, old_price: 60, rating: 4.5, description: 'Classic black wool fedora hat perfect for a sophisticated autumn look.', img_url: '/products/style1.webp', sub_img_url: ['/products/style1_2.webp', '/products/style1_1.webp', '/products/style1_4.webp'] },
  { name: 'Floral Maxi Dress', slug: 'long-brown-dress', category: 'Clothing', price: 120, old_price: 150, rating: 5, description: 'Elegant long-sleeved floral maxi dress crafted from breathable silk blend.', img_url: '/products/dress3.webp', sub_img_url: ['/products/dress2.webp', '/products/dress.webp', '/products/dress2.webp'] },
  { name: 'Business Casual Blazer', slug: 'men-casual', category: 'Clothing', price: 270, old_price: 320, rating: 4, description: 'Premium tailored black blazer paired with cotton chinos for a modern business-casual style.', img_url: '/products/m-style.webp', sub_img_url: ['/products/m-style1.webp', '/products/m-style3.webp', '/products/m-style1.webp'] },
  { name: 'Luxury Teddy Coat', slug: 'woman-brown-coat', category: 'Clothing', price: 100, old_price: 180, rating: 4.5, description: 'Luxury oversized teddy coat in chocolate brown with ultra-soft faux fur lining.', img_url: '/products/woman-coats1.webp', sub_img_url: ['/products/woman-coats2.webp', '/products/woman-coats3.webp', '/products/woman-coats4.webp'] },
  { name: 'Urban Brimmed Hat', slug: 'black-hat2', category: 'Accessories', price: 45, old_price: 55, rating: 3.5, description: 'Versatile black brimmed hat featuring a sleek minimalist design for daily wear.', img_url: '/products/style1.webp', sub_img_url: ['/products/style1_2.webp', '/products/style1_1.webp', '/products/style1_4.webp'] },
  { name: 'Boho Summer Dress', slug: 'long-brown-dress2', category: 'Clothing', price: 120, old_price: 140, rating: 4.5, description: 'Flowy bohemian style dress in earth tones, ideal for outdoor gatherings.', img_url: '/products/dress3.webp', sub_img_url: ['/products/dress2.webp', '/products/dress.webp', '/products/dress2.webp'] },
  { name: 'Slim-Fit Dark Jacket', slug: 'men-casual2', category: 'Clothing', price: 270, old_price: 300, rating: 5, description: 'Sophisticated urban outfit featuring a slim-fit dark jacket and monochrome layers.', img_url: '/products/m-style.webp', sub_img_url: ['/products/m-style1.webp', '/products/m-style3.webp', '/products/m-style1.webp'] },
  { name: 'Insulated Winter Coat', slug: 'woman-brown-coat2', category: 'Clothing', price: 100, old_price: 130, rating: 0, description: 'Warm insulated winter coat designed for extreme comfort and high-fashion appeal.', img_url: '/products/woman-coats1.webp', sub_img_url: ['/products/woman-coats2.webp', '/products/woman-coats3.webp', '/products/woman-coats4.webp'] },
  { name: 'Elegant Evening Gown', slug: 'elegant-evening-gown', category: 'Clothing', price: 350, old_price: 420, rating: 4.9, description: 'Experience pure luxury with our silk-finish night collection, designed for high-end gala events.', img_url: '/products/woman-coats1.webp', sub_img_url: ['/products/woman-coats1.webp', '/products/woman-coats1.webp', '/products/woman-coats1.webp'] },
  { name: 'Vintage Denim Jacket', slug: 'vintage-denim-jacket', category: 'Clothing', price: 85, old_price: 115, rating: 4.2, description: 'A timeless classic designed for the modern street-style enthusiast with rugged durability.', img_url: '/products/menJeans.webp', sub_img_url: ['/products/menJeans.webp', '/products/menJeans.webp', '/products/menJeans.webp'] },
  { name: 'Leather Loafers', slug: 'leather-loafers', category: 'Footwear', price: 160, old_price: 210, rating: 4.7, description: 'Premium Italian leather meets ultimate everyday comfort in these handcrafted loafers.', img_url: '/products/menShoes.webp', sub_img_url: ['/products/menShoes.webp', '/products/menShoes.webp', '/products/menShoes.webp'] },
  { name: 'Floral Summer Mini', slug: 'floral-summer-mini', category: 'Clothing', price: 65, old_price: 85, rating: 4.4, description: 'Light, breathable, and perfect for your next sunny getaway or beachside brunch.', img_url: '/products/dress1.webp', sub_img_url: ['/products/dress1.webp', '/products/dress1.webp', '/products/dress1.webp'] },
  { name: 'Minimalist Cotton Tee', slug: 'minimalist-cotton-tee', category: 'Clothing', price: 25, old_price: 35, rating: 5, description: 'The foundation of every wardrobe. Crafted from 100% organic premium cotton.', img_url: '/products/babyClothes.webp', sub_img_url: ['/products/babyClothes.webp', '/products/babyClothes.webp', '/products/babyClothes.webp'] },
  { name: 'Urban Canvas Sneakers', slug: 'urban-canvas-sneakers', category: 'Footwear', price: 70, old_price: 90, rating: 4.1, description: 'Versatile footwear designed to keep up with your dynamic city lifestyle.', img_url: '/products/babyShoes.webp', sub_img_url: ['/products/babyShoes.webp', '/products/babyShoes.webp', '/products/babyShoes.webp'] },
  { name: 'Boho-Chic Knitwear', slug: 'boho-chic-knitwear', category: 'Clothing', price: 95, old_price: 125, rating: 4.6, description: 'Cozy up in style with our hand-knitted seasonal textures and relaxed fit.', img_url: '/products/womenJeans.webp', sub_img_url: ['/products/womenJeans.webp', '/products/womenJeans.webp', '/products/womenJeans.webp'] },
  { name: 'Luxury Jewelry Box', slug: 'luxury-jewelry-box', category: 'Accessories', price: 110, old_price: 150, rating: 4.8, description: 'Organize your elegance with our premium velvet-lined cases, perfect for precious gems.', img_url: '/products/Access.webp', sub_img_url: ['/products/Access.webp', '/products/Access.webp', '/products/Access.webp'] }
]

export default products