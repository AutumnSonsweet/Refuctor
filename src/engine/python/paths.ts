/** Paths of a project's files: relative to its root, with forward slashes. */

/** The folder a path is in, `''` at the root. */
export const folderOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf('/')));

/** A path in a folder, `''` being the root. */
export const inFolder = (folder: string, name: string) => (folder ? `${folder}/${name}` : name);

/** The last part of a path: `cart.py` for `shop/cart.py`. */
export const fileNameOf = (path: string) => path.slice(path.lastIndexOf('/') + 1);

/** A module's name in its folder: `cart` for `shop/cart.py`. */
export const stemOf = (path: string) => fileNameOf(path).replace(/\.pyw?$/i, '');
