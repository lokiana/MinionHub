// Read metadata and IL only. Never load the target assembly into the runtime.
using System;
using System.IO;
using Mono.Cecil;

static class Inspect {
    static int Main(string[] args) {
        try {
            string mode = "il", file = null, filter = "";
            int skip = 0, limit = int.MaxValue;
            foreach (var arg in args) {
                if (arg.StartsWith("--filter=")) filter = arg.Substring(9);
                else if (arg.StartsWith("--offset=")) skip = int.Parse(arg.Substring(9));
                else if (arg.StartsWith("--limit=")) limit = int.Parse(arg.Substring(8));
                else if (arg.StartsWith("--")) mode = arg.Substring(2);
                else if (file == null) file = arg;
                else throw new ArgumentException("Expected one assembly path.");
            }
            if (file == null || !Array.Exists(new[]{"assembly","assemblyref","typedef","method","fields","property","il"}, m => m == mode))
                throw new ArgumentException("Usage: monodis [--assembly|--assemblyref|--typedef|--method|--fields|--property|--il] [--filter=text] file.dll");
            using (var module = ModuleDefinition.ReadModule(Path.GetFullPath(file))) {
                int index = 0;
                Action<string> emit = line => {
                    if (line.IndexOf(filter, StringComparison.OrdinalIgnoreCase) < 0) return;
                    if (index++ < skip) return;
                    if (index - skip <= limit) Console.WriteLine(line);
                };
                if (mode == "assembly") emit(module.Assembly == null ? module.Name : module.Assembly.Name.FullName);
                else if (mode == "assemblyref") {
                    foreach (var reference in module.AssemblyReferences) emit(reference.FullName);
                } else foreach (var type in module.GetTypes()) {
                    if (index - skip > limit) break;
                    if (mode == "typedef") emit(type.FullName + (type.BaseType == null ? "" : " extends " + type.BaseType.FullName));
                    if (mode == "fields") foreach (var field in type.Fields) emit(field.Attributes + " " + field.FullName);
                    if (mode == "property") foreach (var prop in type.Properties) emit(prop.FullName);
                    if (mode == "method" || mode == "il") foreach (var method in type.Methods) {
                        if (index - skip > limit) break;
                        var name = method.Attributes + " " + method.FullName;
                        emit(name);
                        if (mode == "il" && method.HasBody && name.IndexOf(filter, StringComparison.OrdinalIgnoreCase) >= 0)
                            foreach (var op in method.Body.Instructions) {
                                if (index - skip > limit) break;
                                emit(name + "  " + op);
                            }
                    }
                }
                if (index - skip > limit) Console.WriteLine("[more: --offset=" + (skip + limit) + "]");
            }
            return 0;
        } catch (Exception e) { Console.Error.WriteLine(e.Message); return 1; }
    }
}
