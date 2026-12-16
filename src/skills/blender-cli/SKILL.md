---
name: blender-cli
description: Анализ, создание и правка сцен .blend, рендер кадров и экспорт моделей через Blender в фоновом режиме и Python bpy.
---

Проверь `blender --version`. На macOS проверь также /Applications/Blender.app/Contents/MacOS/Blender, на Windows — установленную версию в Blender Foundation. Если доступна лишь сводка MinionHub о вложении, отделяй сведения из неё от проверок в Blender.

Для изучения сцены в фоне подставь путь к файлу и выполни

```sh
blender -b --factory-startup --disable-autoexec "scene.blend" --python-exit-code 1 --python-expr "import bpy; print(bpy.data.filepath, [(o.name, o.type) for o in bpy.context.scene.objects][:80])"
```

Проверь загруженный файл, единицы, масштаб, активную камеру, диапазон кадров и внешние ресурсы. Не включай автозапуск встроенных скриптов. Для модификации используй собственный проверенный скрипт через `--python-exit-code 1 --python "task.py" -- "output.blend"`. Аргументы скрипта идут после `--`. Сохрани отдельную копию через bpy.ops.wm.save_as_mainfile. При создании с нуля явно очисти стартовую сцену.

Параметры рендера задавай после загрузки сцены, команду рендера ставь последней. Например, для одного кадра

```sh
blender -b --factory-startup --disable-autoexec "output.blend" -o "//preview_####" -F PNG -f 1
```

Проверь код выхода, открой сохранённый файл в новом процессе, сверяй геометрию, материалы и зависимости. Для экспорта проверь поддерживаемые версией операторы bpy.ops и повторный импорт. Осмотри тестовый кадр перед запуском всей последовательности. Сдавай только запрошенные файлы.
