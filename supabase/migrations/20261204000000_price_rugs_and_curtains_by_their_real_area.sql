-- Charge a rug for the area it actually is
--
-- `quantity` was doing two jobs. On the 202 items the catalogue sells by the
-- piece it meant pieces; on the nine it sells by the metre or the square metre
-- it meant area - and it is an integer, so a 2.5 m² rug had to be rounded up to
-- 3 before it could be sent at all. The customer paid for half a metre of rug
-- that does not exist, and no amount of care in the apps could fix it, because
-- the column could not hold the number.
--
-- So the two jobs are split. `quantity` goes back to meaning pieces, and the
-- measurement rides alongside in `area_m2`, to the centimetre. A line with no
-- `area_m2` prices at coalesce(null, 1) - exactly what it has always priced at.
-- Every by-the-piece line, and every build of the phone app already in people's
-- hands, comes out byte for byte the same. Checked against all 27 existing
-- orders that still price: 13,803.00 before, 13,803.00 after, and the same
-- item_count on every one.
--
-- item_count is deliberately left counting the rounded-up units rather than the
-- pieces. It feeds the minimum-order rule (currently 2) and the subscription
-- allowance, and a rug has always counted there as its square metres. Making it
-- 1 would start refusing an order for a single rug that goes through today.

CREATE OR REPLACE FUNCTION public._price_items(p_items jsonb)
 RETURNS TABLE(items jsonb, cart_total numeric, item_count integer, services text[])
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_item jsonb;
  v_qty integer;
  v_price numeric;
  v_size text;
  v_unit text;
  v_area numeric;
  v_units numeric;
begin
  items := '[]'::jsonb; cart_total := 0; item_count := 0; services := '{}';
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'empty_cart';
  end if;
  if jsonb_array_length(p_items) > 100 then
    raise exception 'too_many_items';
  end if;
  for v_item in select value from jsonb_array_elements(p_items) loop
    -- How many pieces. A rug is one piece whatever its size.
    begin
      v_qty := (v_item->>'quantity')::integer;
    exception when others then
      raise exception 'invalid_quantity';
    end;
    if v_qty is null or v_qty < 1 or v_qty > 500 then
      raise exception 'invalid_quantity';
    end if;

    select pr.price, pr.unit into v_price, v_unit from public.prices pr
    where pr.item_type = v_item->>'name' and pr.service_type = v_item->>'service_type' and pr.is_active;
    if v_price is null then
      raise exception 'unknown_item';
    end if;

    -- How big, for the nine items sold by the metre or the square metre.
    -- Honoured only for those: an area on a by-the-piece line is a client
    -- getting it wrong, and obeying it would change that line's price.
    v_area := null;
    if v_unit in ('sqm', 'meter') and (v_item ? 'area_m2') then
      begin
        v_area := round((v_item->>'area_m2')::numeric, 2);
      exception when others then
        raise exception 'invalid_area';
      end;
      if v_area is null or v_area <= 0 or v_area > 500 then
        raise exception 'invalid_area';
      end if;
    end if;

    -- The same ceiling of 500 billable units a line has always had.
    v_units := coalesce(v_area, 1) * v_qty;
    if v_units > 500 then
      raise exception 'invalid_quantity';
    end if;

    -- The measurement is shown to staff and to the customer, so nothing but a
    -- plain number, or "L x W", survives. A line that fails the shape loses its
    -- size rather than failing the order: the price never depended on this field.
    v_size := nullif(btrim(coalesce(v_item->>'size', '')), '');
    if v_size is not null
       and v_size !~ '^[0-9]{1,3}(\.[0-9]{1,2})?([ ]*[x×*][ ]*[0-9]{1,3}(\.[0-9]{1,2})?)?$' then
      v_size := null;
    end if;

    -- strip_nulls keeps a line without a size, or without an area, byte-identical
    -- to what this function produced before either field existed
    items := items || jsonb_strip_nulls(jsonb_build_object(
      'name', v_item->>'name',
      'service_type', v_item->>'service_type',
      'quantity', v_qty,
      'price', v_price,
      'size', v_size,
      'area_m2', v_area));

    -- Rounded per line, because the receipt prints a total per line and the
    -- printed lines have to add up to the subtotal the customer is charged.
    cart_total := cart_total + round(v_price * v_units, 2);

    -- Units, not pieces - see the note at the top of this file.
    item_count := item_count + ceil(v_units)::integer;

    if not ((v_item->>'service_type') = any(services)) then
      services := services || (v_item->>'service_type');
    end if;
  end loop;
  return next;
end;
$function$;
