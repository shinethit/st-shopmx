-- Dev seed only. Do NOT run on hosted production.
-- Creates one shop + admin/cashier profiles without Auth users
-- (auth_user_id null until staff-admin provisions them) and sample docs.
-- PINs are set via set_staff_pin (service_role): admin 11111111,
-- cashier1 12345678 — dev only, change before any real use.
insert into shopmx.shops (id, name)
values ('11111111-1111-1111-1111-111111111111', 'Dev Shop')
on conflict (id) do nothing;

insert into shopmx.staff_profiles (id, shop_id, username, role, permissions)
values
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
   '11111111-1111-1111-1111-111111111111', 'admin', 'admin', '{}'),
  ('cccccccc-cccc-cccc-cccc-cccccccccccc',
   '11111111-1111-1111-1111-111111111111', 'cashier1', 'cashier',
   array['pos'])
on conflict (id) do nothing;

select shopmx.set_staff_pin(
  'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', '11111111');
select shopmx.set_staff_pin(
  'cccccccc-cccc-cccc-cccc-cccccccccccc', '12345678');

insert into shopmx.shop_documents
  (shop_id, collection, uid, data, updated_at_ms)
values
  ('11111111-1111-1111-1111-111111111111', 'settings', 'settings',
   '{"shopName":"Dev Shop"}', 1),
  ('11111111-1111-1111-1111-111111111111', 'products', 'p1',
   '{"name":"Tea","price":1000,"stock":10}', 1)
on conflict (shop_id, collection, uid) do nothing;
