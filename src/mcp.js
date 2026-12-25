
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod/v4';
import * as c from './core.js';
import { withUser } from './store.js';

const item = z.object({
  id: z.string(),
  name: z.string(),
  qty: z.number(),
  price: z.number(),
  restaurantId: z.string()
});

const cart = z.object({
  items: z.array(item),
  total: z.number()
});

const order = z.object({
  id: z.string(),
  status: z.string(),
  items: z.array(item),
  total: z.number()
});

const dish = z.object({
  id: z.string(),
  name: z.string(),
  price: z.number(),
  spice_level: z.number(),
  veg_type: z.string(),
  allergens: z.array(z.string()),
  eta: z.number()
});

const restaurant = z.object({
  id: z.string(),
  name: z.string(),
  cuisine: z.string(),
  rating: z.number(),
  dishes: z.array(dish)
});

function safeMenu(user, restaurantData, filters = {}) {
  return restaurantData.dishes
    .filter(d => {
      if (d.restaurantId !== restaurantData.id) return false;
      if (d.violates?.length) return false;

      if (filters.max_price != null && d.price > filters.max_price) {
        return false;
      }

      if (filters.max_eta != null && d.eta > filters.max_eta) {
        return false;
      }

      if (filters.min_spice != null && d.spice_level < filters.min_spice) {
        return false;
      }

      if (filters.veg === true && d.veg_type !== 'veg') {
        return false;
      }

      if (filters.veg === false && d.veg_type === 'veg') {
        return false;
      }

      if (
        filters.query &&
        !d.name.toLowerCase().includes(filters.query.toLowerCase())
      ) {
        return false;
      }

      return true;
    })
    .map(d => ({
      id: d.id,
      name: d.name,
      price: d.price,
      spice_level: d.spice_level,
      veg_type: d.veg_type,
      allergens: d.allergens,
      eta: d.eta
    }));
}

export function buildServer(userId) {
  const server = new McpServer({
    name: 'genie-food-server',
    version: '1.0.0'
  });

  const tool = (name, description, inputShape, outputShape, op) => {
    const inputSchema = z.object(inputShape);
    const outputSchema = z.object(outputShape);

    return server.registerTool(
      name,
      {
        description,
        inputSchema,
        outputSchema
      },
      async args => {
        try {
          const raw = await withUser(
            userId,
            user => op(user, args)
          );

          const out = outputSchema.parse(raw);

          return {
            content: [
              {
                type: 'text',
                text: JSON.stringify(out)
              }
            ],
            structuredContent: out
          };
        } catch (error) {
          console.error(`MCP tool ${name} failed:`, error);

          return {
            content: [
              {
                type: 'text',
                text: error?.message || 'Tool execution failed'
              }
            ],
            isError: true
          };
        }
      }
    );
  };

  // 1. Search restaurants
  tool(
    'search_restaurants',
    'Search open restaurants and their available dishes. Use max_price for maximum dish price, min_spice for minimum spice level (1=mild, higher=spicier), veg for vegetarian preference, min_rating for minimum restaurant rating, and max_eta for maximum delivery time. Use cuisine only when explicitly specified. Use query only for matching dish names, NOT for spice preferences.',
    {
      cuisine: z.string().optional(),
      query: z.string().optional(),
      veg: z.boolean().optional(),
      max_price: z.number().optional(),
      min_rating: z.number().optional(),
      max_eta: z.number().optional(),
      min_spice: z.number().optional()
    },
    {
      restaurants: z.array(restaurant)
    },
    (u, f) => ({
      restaurants: [...c.restaurants.values()]
        .filter(r =>
          r.is_open &&
          r.city === u.city &&
          r.rating >= (f.min_rating ?? 0) &&
          (
            !f.cuisine ||
            r.cuisine.toLowerCase() === f.cuisine.toLowerCase()
          )
        )
        .sort((a, b) => b.rating - a.rating)
        .map(r => ({
          ...r,
          dishes: safeMenu(u, r, f).slice(0, 3)
        }))
        .filter(r => r.dishes.length > 0)
        .slice(0, 8)
    })
  );

  // 2. Get restaurant menu
  tool(
    'get_menu',
    'Get the available menu for a specific restaurant.',
    {
      restaurant_id: z.string()
    },
    {
      restaurant: restaurant
    },
    (u, args) => {
      const r = c.restaurants.get(args.restaurant_id);

      if (!r || !r.is_open || r.city !== u.city) {
        throw new Error('Restaurant not available.');
      }

      return {
        restaurant: {
          ...r,
          dishes: safeMenu(u, r)
        }
      };
    }
  );

  // 3. Add item to cart
  tool(
    'add_to_cart',
    'Add a dish to the user cart. Use the exact dish ID and restaurant ID returned by search_restaurants or get_menu.',
    {
      restaurant_id: z.string(),
      dish_id: z.string(),
      quantity: z.number().int().min(1).max(20)
    },
    {
      cart: cart
    },
    (u, args) => {
      const r = c.restaurants.get(args.restaurant_id);

      if (!r || !r.is_open || r.city !== u.city) {
        throw new Error('Restaurant not available.');
      }

      const d = r.dishes.find(x => x.id === args.dish_id);

      if (!d || d.restaurantId !== r.id || d.violates?.length) {
        throw new Error('Dish not available.');
      }

      return {
        cart: c.addToCart(u, r, d, args.quantity)
      };
    }
  );

  // 4. View cart
  tool(
    'view_cart',
    'View the current shopping cart.',
    {},
    {
      cart: cart
    },
    u => ({
      cart: c.getCart(u)
    })
  );

  // 5. Preview order
  tool(
    'preview_order',
    'Preview the cart and calculate the final total before placing an order. Always call this after changing the cart. It returns a confirmationId that must be used to place the order.',
    {},
    {
      confirmationId: z.string(),
      needsLargeOrderConfirm: z.boolean(),
      overBudget: z.boolean(),
      cart: cart
    },
    u => c.previewOrder(u)
  );

  // 6. Place order
  tool(
    'place_order',
    'Place the order only after the user explicitly confirms the preview. Use the confirmation_id returned by preview_order. For orders above the large-order threshold, require the exact user message: yes, confirm large order.',
    {
      confirmation_id: z.string(),
      confirm_large_order: z.boolean().optional()
    },
    {
      order: order
    },
    (u, args) => c.placeOrder(u, args)
  );

  // 7. Track order
  tool(
    'track_order',
    'Track the status of an existing order.',
    {
      order_id: z.string()
    },
    {
      order: order
    },
    (u, args) => ({
      order: c.trackOrder(u, args.order_id)
    })
  );

  // 8. Cancel order
  tool(
    'cancel_order',
    'Cancel an existing order if cancellation is allowed.',
    {
      order_id: z.string()
    },
    {
      order: order
    },
    (u, args) => ({
      order: c.cancelOrder(u, args.order_id)
    })
  );

  return server;
}
