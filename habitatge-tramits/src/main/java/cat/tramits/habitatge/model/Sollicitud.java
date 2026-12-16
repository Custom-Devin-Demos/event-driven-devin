package cat.tramits.habitatge.model;

import java.util.ArrayList;
import java.util.List;

public class Sollicitud {
    private String idServei;
    private Solicitant solicitant;
    private Habitatge habitatge;
    private List<DocumentAdjunt> documents = new ArrayList<>();
    private boolean declaracioResponsable;

    public String getIdServei() { return idServei; }
    public void setIdServei(String idServei) { this.idServei = idServei; }
    public Solicitant getSolicitant() { return solicitant; }
    public void setSolicitant(Solicitant solicitant) { this.solicitant = solicitant; }
    public Habitatge getHabitatge() { return habitatge; }
    public void setHabitatge(Habitatge habitatge) { this.habitatge = habitatge; }
    public List<DocumentAdjunt> getDocuments() { return documents; }
    public void setDocuments(List<DocumentAdjunt> documents) { this.documents = documents; }
    public boolean isDeclaracioResponsable() { return declaracioResponsable; }
    public void setDeclaracioResponsable(boolean declaracioResponsable) { this.declaracioResponsable = declaracioResponsable; }
}
