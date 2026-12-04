# Branded fax cover (2026-12-04, owner: "what if I want a branded cover")

The cover page the app puts in front of every RingRx fax now carries the practice letterhead.

- **Logo:** `public/brand/logo-full-black-fax.png`, made from the white lockup by turning every pixel at or above alpha 110 solid black and dropping the rest. A fax machine prints grey as speckle, so the logo has no grey at all. A test checks every opaque pixel is pure black.
- **Header:** logo on the left. To its right sit the practice name, address, phone and return fax, and the website.
- **Body:** a double rule, then the FAX title. The field rows are unchanged.
- **Confidentiality:** the boxed notice still sits at the foot of the page.
- **What stays the same:** no patient information on the cover, black ink only, 10 pt minimum. The chart copy still has no cover.
- **Missing logo file:** the cover still goes out, with the practice name printed in type. A fax with no logo beats no fax.
