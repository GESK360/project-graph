import { type Project, service } from "@/core/Project";
import { AIObjectReferenceRegistry } from "./AIObjectReferenceRegistry";
import { AIProjectReferenceStore } from "./AIProjectReferenceStore";

@service("toolReferences")
export class ProjectToolReferences {
  private references?: AIObjectReferenceRegistry;
  private initialized?: Promise<AIObjectReferenceRegistry>;

  getProjectReferences(project: Project) {
    return (this.references ??= new AIObjectReferenceRegistry(project));
  }

  prepareProjectReferences(project: Project) {
    const references = this.getProjectReferences(project);
    return (this.initialized ??= AIProjectReferenceStore.load(project).then((snapshot) => {
      if (snapshot) references.restoreSnapshot(snapshot);
      return references;
    }));
  }
}
