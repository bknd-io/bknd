export default {
   vite: {
      resolve: {
         // bknd (file:../../app) resolves `react`/`react-dom` to bun's global
         // copy while the example's renderer uses its local copy. Two distinct
         // React instances means `resolveDispatcher()` returns null in one of
         // them, producing "Cannot read properties of null (reading 'useRef')".
         // Dedupe ensures a single React instance everywhere (client, ssr, rsc)
         // without replacing paths, so `react-server` conditions still apply.
         dedupe: ["react", "react-dom"],
      },
   },
};
