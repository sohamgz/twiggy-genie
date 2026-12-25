
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod/v4';
import * as c from './core.js';
import { withUser } from './store.js';

const itemSchema = z.object({
  id: z.string(),
  name: z.string(),
  qty: z.number(),
  price: z.number(),
  restaurantId: z.string()
});

const cartSchema = z.object({
  items: z.array(itemSchema),
  total: z.number()
});

const dishSchema = z.object({
  id: z.string(),
  name: z.string(),
  price: z.number(),
  spice_level: z.number(),
  veg_type: z.string(),
  allergens: z.array(z.string()),
  eta: z.number()
});

const restaurantSchema = z.object({
  id: z.string(),
  name: z.string(),
  cuisine: z.string(),
  rating: z.number(),
  dishes: z.array(dishSchema)
});

const orderSchema = z.object({
  id: z.string(),
  status: z.string(),
  items: z.array(itemSchema),
  total: z.number()
});

export function buildServer(userId) {
  const server = new McpServer({
    name: 'genie-food-server',
    version: '1.0.0'
  });

  // Register every tool with complete Zod v4 schemas.
  function tool(name, description, inputShape, outputShape, operation) {
    const inputSchema = z.object(inputShape);
    const outputSchema = z.object(outputShape);

    server.registerTool(
      name,
      {
        description,
        inputSchema,
        outputSchema
      },
      async args => {
        try {
          const result = await withUser(
            userId,
            user => operation(user, args)
          );

          const validated = outputSchema.parse(result);

          return {
            content: [
              {
                type: 'text',
                text: JSON.stringify(validated)
              }
            ],
            structuredContent: validated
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
  }

  // 1. Search restaurants and dishes
  tool(
    'search_restaurants',
    'Find restaurants and dishes matching the user's preferences. Use max_price for maximum dish price, min_spice for minimum spice level (1=mild, higher=spicier), veg for vegetarian preference, min_rating for minimum rating, max_eta for maximum delivery time. Use cuisine only when explicitly specified. Use query only for dish-name matching, never for spice preferences.',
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
      restaurants: z.array(restaurantSchema)
    },
    (user, filters) => {
      const matches = c.searchDishes(user, {
        cuisine: filters.cuisine,
        query: filters.query,
        maxPrice: filters.max_price,
        minRating: filters.min_rating,
        maxEta: filters.max_eta,
        minSpice: filters.min_spice
      });

      // Group matching dishes by restaurant.
      const grouped = new Map();

      for (const d of matches) {
        const r = c.restaurants.get(d.restaurant_id);

        if (!r) continue;

        // Apply the vegetarian filter.
        if (filters.veg === true && d.veg_type !== 'veg') continue;
        if (filters.veg === false && d.veg_type === 'veg') continue;

        if (!grouped.has(r.id)) {
          grouped.set(r.id, {
            id: r.id,
            name: r.name,
            cuisine: r.cuisine,
            rating: r.rating,
            dishes: []
          });
        }

        grouped.get(r.id).dishes.push({
          id: d.id,
          name: d.name,
          price: d.price,
          spice_level: d.spice_level,
          veg_type: d.veg_type,
          allergens: d.allergens,
          eta: d.eta
        });
      }

      return {
        restaurants: [...grouped.values()]
          .map(r => ({
            ...r,
            dishes: r.dishes.slice(0, 5)
          }))
          .slice(0, 8)
      };
    }
  );

  // 2. Get a restaurant's complete available menu.
  tool(
    'get_menu',
    'Get the available dishes for a specific restaurant. Use the exact restaurant ID from search results.',
    {
      restaurant_id: z.string()
    },
    {
      restaurant: restaurantSchema
    },
    (user, args) => {
      const r = c.restaurants.get(args.restaurant_id);

      if (!r || !r.is_open || r.city !== user.city) {
        throw new Error('Restaurant not available.');
      }

      const dishes = [...c.dishes.values()]
        .filter(d =>
          d.restaurant_id === r.id &&
          !c.violation(user, d)
        )
        .map(d => ({
          id: d.id,
          name: d.name,
          price: d.price,
          spice_level: d.spice_level,
          veg_type: d.veg_type,
          allergens: d.allergens,
          eta: c.eta(user, r, d.prep_minutes)
        }));

      return {
        restaurant: {
          id: r.id,
          name: r.name,
          cuisine: r.cuisine,
          rating: r.rating,
          dishes
        }
      };
    }
  );

  // 3. Add dishes to cart.
  // Quantity is added to the existing quantity.
  tool(
    'add_to_cart',
    'Add a dish to the cart. Use the exact dish ID and restaurant ID from search results. Quantity means the number of additional units to add.',
    {
      restaurant_id: z.string(),
      dish_id: z.string(),
      quantity: z.number().int().min(1).max(20)
    },
    {
      cart: cartSchema
    },
    (user, args) => {
      const d = c.dishes.get(args.dish_id);

      if (!d || d.restaurant_id !== args.restaurant_id) {
        throw new Error('Dish not found in this restaurant.');
      }

      const existing = c.viewCart(user).items.find(
        i => i.id === args.dish_id
      );

      const newQuantity = (existing?.qty ?? 0) + args.quantity;

      return {
        cart: c.setItem(user, args.dish_id, newQuantity)
      };
    }
  );

  // 4. View cart.
  tool(
    'view_cart',
    'Show the current cart, its items, quantities and total price.',
    {},
    {
      cart: cartSchema
    },
    user => ({
      cart: c.viewCart(user)
    })
  );

  // 5. Preview order.
  tool(
    'preview_order',
    'Preview the cart and calculate the final total. Always call after changing the cart. Return the confirmationId to the user. Do not place the order yet.',
    {},
    {
      confirmationId: z.string(),
      items: z.array(itemSchema),
      total: z.number(),
      needsLargeOrderConfirm: z.boolean(),
      overBudget: z.boolean()
    },
    user => c.previewOrder(user)
  );

  // 6. Place order.
  tool(
    'place_order',
    'Place the order only after the user explicitly confirms the preview. Pass the confirmation_id returned by preview_order. For totals above 2000 rupees, require confirm_large_order to be true after the exact user confirmation: yes, confirm large order.',
    {
      confirmation_id: z.string(),
      confirm_large_order: z.boolean().optional()
    },
    {
      order: orderSchema
    },
    (user, args) => ({
      order: c.placeOrder(
        user,
        args.confirmation_id,
        {
          confirmLarge: args.confirm_large_order ?? false
        }
      )
    })
  );

  // 7. Track order.
  tool(
    'track_order',
    'Track the status of an existing order using its order ID.',
    {
      order_id: z.string()
    },
    {
      order: orderSchema
    },
    (user, args) => ({
      order: c.trackOrder(user, args.order_id)
    })
  );

  // 8. Cancel order.
  tool(
    'cancel_order',
    'Cancel an existing order if its current status permits cancellation.',
    {
      order_id: z.string()
    },
    {
      order: orderSchema
    },
    (user, args) => ({
      order: c.cancelOrder(user, args.order_id)
    })
  );

  return server;
}
