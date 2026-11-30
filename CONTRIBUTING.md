# Desarrollo local

Con Node.js 22 o superior y Git instalados, clona el repositorio y usa las versiones de dependencias del archivo de bloqueo.

```sh
git clone https://github.com/sxrubyo/roho.git
cd roho
npm ci
npm test
npm start
```

Abre [localhost:3210](http://localhost:3210). Para probar el primer arranque en un computador que ya tiene televisores vinculados, asigna una carpeta nueva a `REMOTE_DATA_DIR`. Si otra instancia está en ejecución, elige otro puerto con `REMOTE_PORT`.
